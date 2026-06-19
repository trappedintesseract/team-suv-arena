import React, { useState, useEffect } from 'react';
import { initializeApp } from 'firebase/app';
import { getFirestore, doc, setDoc, updateDoc, onSnapshot, collection, getDocs, query, orderBy } from 'firebase/firestore';
import { Play, Users, Trophy, RefreshCw, ExternalLink, Clock, AlertCircle, CheckCircle2, XCircle, BarChart2, Settings, History, LogIn } from 'lucide-react';

// --- Firebase Setup ---
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID
};

const isFirebaseConfigured = !!firebaseConfig.apiKey;
let app, db;
if (isFirebaseConfigured) {
  app = initializeApp(firebaseConfig);
  db = getFirestore(app);
}

// --- API Helpers ---
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const fetchWithBackoff = async (url, retries = 5) => {
  const delays = [1000, 2000, 4000, 8000, 16000];
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
      const data = await res.json();
      if (data.status !== "OK") throw new Error(data.comment || "CF API Error");
      return data.result;
    } catch (e) {
      if (i === retries - 1) throw e;
      await sleep(delays[i]);
    }
  }
};

const TOPICS = {
  'all': 'Mixed',
  'math': 'Math & Number Theory',
  'dp': 'Dynamic Programming',
  'graphs': 'Graph Theory',
  'data structures': 'Data Structures',
  'greedy': 'Greedy'
};

export default function App() {
  const [teamId, setTeamId] = useState(localStorage.getItem('suv_team_id') || '');
  const [inputTeamId, setInputTeamId] = useState('');
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  const [appState, setAppState] = useState('dashboard');
  const [loadingText, setLoadingText] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const [teamData, setTeamData] = useState({ members: [], ratings: {} });
  const [activeContest, setActiveContest] = useState(null);
  const [contestHistory, setContestHistory] = useState([]);
  
  const [handleInput, setHandleInput] = useState('');
  const [config, setConfig] = useState({ numProblems: 4, duration: 120, topic: 'all' });
  const [timeRemaining, setTimeRemaining] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // --- Firebase Realtime Sync ---
  useEffect(() => {
    if (!isFirebaseConfigured || !isAuthenticated || !teamId) return;

    const unsubscribeTeam = onSnapshot(doc(db, "teams", teamId), (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        setTeamData({ members: data.members || [], ratings: data.ratings || {} });
        
        if (data.activeContest) {
          setActiveContest(data.activeContest);
          setAppState('arena');
          
          const elapsed = Math.floor(Date.now() / 1000) - data.activeContest.startTime;
          const remain = (data.activeContest.duration * 60) - elapsed;
          setTimeRemaining(Math.max(0, remain));
        } else {
          setActiveContest(null);
          if (appState === 'arena') setAppState('dashboard');
        }
      } else {
        setDoc(doc(db, "teams", teamId), { members: [], ratings: {}, activeContest: null });
      }
    });

    const fetchHistory = async () => {
      const q = query(collection(db, "teams", teamId, "history"), orderBy("timestamp", "desc"));
      const querySnapshot = await getDocs(q);
      const hist = [];
      querySnapshot.forEach((d) => hist.push({ id: d.id, ...d.data() }));
      setContestHistory(hist);
    };
    fetchHistory();

    return () => unsubscribeTeam();
  }, [isAuthenticated, teamId]);

  useEffect(() => {
    let interval;
    if (appState === 'arena' && timeRemaining > 0) {
      interval = setInterval(() => setTimeRemaining(prev => Math.max(0, prev - 1)), 1000);
    } else if (appState === 'arena' && timeRemaining === 0 && activeContest) {
      handleEndContest();
    }
    return () => clearInterval(interval);
  }, [appState, timeRemaining]);

  const handleLogin = (e) => {
    e.preventDefault();
    const id = inputTeamId.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!id) return;
    setTeamId(id);
    localStorage.setItem('suv_team_id', id);
    setIsAuthenticated(true);
  };

  const addHandle = async (e) => {
    e.preventDefault();
    const h = handleInput.trim();
    if (!h || teamData.members.includes(h)) return;
    
    const newMembers = [...teamData.members, h];
    const initialTopics = {};
    Object.keys(TOPICS).forEach(key => initialTopics[key] = 1500); // Start everywhere at 1500
    
    const newRatings = { ...teamData.ratings, [h]: { overall: 1500, contests: 0, topics: initialTopics } };
    
    await updateDoc(doc(db, "teams", teamId), { members: newMembers, ratings: newRatings });
    setHandleInput('');
  };

  const generateContest = async () => {
    if (teamData.members.length === 0) {
      setErrorMessage('Add at least one member first.');
      return;
    }
    setAppState('loading');
    setErrorMessage('');
    
    try {
      const solvedSet = new Set();
      
      // 1. Prevent repeating problems from team history
      contestHistory.forEach(contest => {
        contest.problems.forEach(p => solvedSet.add(`${p.contestId}${p.index}`));
      });

      // 2. Add individual CF solved history
      for (const handle of teamData.members) {
        setLoadingText(`Checking ${handle}'s history...`);
        const submissions = await fetchWithBackoff(`https://codeforces.com/api/user.status?handle=${handle}`);
        submissions.forEach(sub => {
          if (sub.verdict === 'OK' && sub.problem && sub.problem.contestId) {
            solvedSet.add(`${sub.problem.contestId}${sub.problem.index}`);
          }
        });
        await sleep(400);
      }

      setLoadingText('Fetching CF Problemset...');
      let problemData = await fetchWithBackoff('https://codeforces.com/api/problemset.problems');
      let allProblems = problemData.problems;

      if (config.topic !== 'all') {
        allProblems = allProblems.filter(p => p.tags.some(t => t.toLowerCase().includes(config.topic)));
      }

      setLoadingText('Running Matchmaking Algorithm...');
      let totalRating = 0;
      teamData.members.forEach(h => totalRating += (teamData.ratings[h]?.topics[config.topic] || 1500));
      const avgRating = Math.round((totalRating / teamData.members.length) / 100) * 100;

      const targetRatings = [];
      let currentDifficulty = avgRating - 100; // Problem A is slightly easier than your team average
      for (let i = 0; i < config.numProblems; i++) {
        targetRatings.push(currentDifficulty);
        currentDifficulty += 100;
      }

      const selectedProblems = [];
      for (let i = 0; i < targetRatings.length; i++) {
        const rating = targetRatings[i];
        const candidates = allProblems.filter(p => 
          p.rating === rating && p.contestId > 1000 &&
          !solvedSet.has(`${p.contestId}${p.index}`) &&
          !selectedProblems.some(sp => sp.contestId === p.contestId && sp.index === p.index)
        );

        if (candidates.length > 0) {
          const randomProblem = candidates[Math.floor(Math.random() * candidates.length)];
          selectedProblems.push({ ...randomProblem, letter: String.fromCharCode(65 + i) });
        } else {
          const fallback = allProblems.find(p => p.rating >= rating - 100 && p.rating <= rating + 100 && p.contestId > 1000 && !solvedSet.has(`${p.contestId}${p.index}`));
          if (fallback) selectedProblems.push({ ...fallback, letter: String.fromCharCode(65 + i) });
        }
      }

      if (selectedProblems.length < config.numProblems) throw new Error("Not enough unseen problems found. Broaden criteria.");

      const initialStandings = {};
      teamData.members.forEach(h => {
        initialStandings[h] = {};
        selectedProblems.forEach(p => initialStandings[h][`${p.contestId}${p.index}`] = { status: 'PENDING', attempts: 0 });
      });

      const newContest = {
        startTime: Math.floor(Date.now() / 1000),
        duration: config.duration,
        topic: config.topic,
        problems: selectedProblems,
        standings: initialStandings
      };

      await updateDoc(doc(db, "teams", teamId), { activeContest: newContest });

    } catch (err) {
      setErrorMessage(`Generation Error: ${err.message}`);
      setAppState('dashboard');
    }
  };

  const updateStandings = async () => {
    if (isRefreshing || !activeContest) return;
    setIsRefreshing(true);

    try {
      const newStandings = { ...activeContest.standings };
      const problemKeys = activeContest.problems.map(p => `${p.contestId}${p.index}`);

      for (const handle of teamData.members) {
        const submissions = await fetchWithBackoff(`https://codeforces.com/api/user.status?handle=${handle}&from=1&count=20`);
        
        submissions.forEach(sub => {
          if (sub.creationTimeSeconds >= activeContest.startTime && sub.problem && sub.problem.contestId) {
            const pKey = `${sub.problem.contestId}${sub.problem.index}`;
            if (problemKeys.includes(pKey)) {
              const currentStatus = newStandings[handle][pKey];
              if (currentStatus.status !== 'OK') {
                if (sub.verdict === 'OK') {
                  const minutesTaken = Math.floor((sub.creationTimeSeconds - activeContest.startTime) / 60);
                  newStandings[handle][pKey] = { status: 'OK', time: minutesTaken, attempts: currentStatus.attempts + 1 };
                } else if (sub.verdict !== 'TESTING') {
                   newStandings[handle][pKey] = { status: 'WA', attempts: currentStatus.attempts + 1 };
                }
              }
            }
          }
        });
        await sleep(300);
      }
      await updateDoc(doc(db, "teams", teamId), { 'activeContest.standings': newStandings });
    } catch (err) {
      alert(`Error updating: ${err.message}`);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleEndContest = async () => {
    if(!window.confirm('End contest and calculate ratings for everyone?')) return;
    setAppState('loading');
    setLoadingText('Saving to History & Calculating ELO...');

    const newRatings = { ...teamData.ratings };
    const sessionChanges = {};

    teamData.members.forEach(handle => {
      const userStats = newRatings[handle];
      const currentOverall = userStats.overall;
      const currentTopic = userStats.topics[activeContest.topic];
      let delta = 0;

      activeContest.problems.forEach(p => {
        const pKey = `${p.contestId}${p.index}`;
        const pRating = p.rating || 1500;
        const status = activeContest.standings[handle][pKey];

        // ELO Calculation Logic
        if (status.status === 'OK') delta += Math.round(Math.max(5, ((pRating - currentTopic) * 0.1) + 15));
        else if (status.status === 'WA') delta -= Math.round(Math.max(2, ((currentTopic - pRating) * 0.05) + 8));
        else delta -= 2; 
      });

      if (delta > 100) delta = 100;
      if (delta < -50) delta = -50;

      newRatings[handle] = {
        ...userStats,
        overall: Math.round(currentOverall + (delta * 0.5)), 
        contests: userStats.contests + 1,
        topics: { ...userStats.topics, [activeContest.topic]: currentTopic + delta }
      };
      sessionChanges[handle] = delta;
    });

    const historyRef = doc(collection(db, "teams", teamId, "history"));
    await setDoc(historyRef, {
      timestamp: Math.floor(Date.now() / 1000),
      topic: activeContest.topic,
      problems: activeContest.problems,
      standings: activeContest.standings,
      ratingChanges: sessionChanges
    });

    await updateDoc(doc(db, "teams", teamId), { 
      ratings: newRatings, 
      activeContest: null 
    });

    const q = query(collection(db, "teams", teamId, "history"), orderBy("timestamp", "desc"));
    const querySnapshot = await getDocs(q);
    const hist = [];
    querySnapshot.forEach((d) => hist.push({ id: d.id, ...d.data() }));
    setContestHistory(hist);
    
    setAppState('dashboard');
  };

  const formatSecToMin = (seconds) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  // --- Views ---
  if (!isFirebaseConfigured) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-6">
        <div className="max-w-xl bg-slate-900 p-8 rounded-2xl border border-red-500/50 shadow-2xl">
          <AlertCircle className="w-12 h-12 text-red-500 mb-4" />
          <h1 className="text-2xl font-bold mb-2">Database Setup Required</h1>
          <p className="text-slate-400 mb-6">To enable real-time multiplayer and permanent history, add your free Firebase configuration.</p>
          <div className="bg-slate-950 p-4 rounded-lg font-mono text-sm text-emerald-400 overflow-x-auto">
            <p>1. Go to console.firebase.google.com</p>
            <p>2. Create a free project & add a Web App.</p>
            <p>3. Create a Cloud Firestore database.</p>
            <p>4. Create a .env file in your code and add:</p>
            <br/>
            <p>VITE_FIREBASE_API_KEY=your_key</p>
            <p>VITE_FIREBASE_PROJECT_ID=your_id</p>
            <p>...etc</p>
          </div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-slate-900 p-8 rounded-2xl border border-slate-800 shadow-2xl text-center">
          <Trophy className="w-16 h-16 text-blue-500 mx-auto mb-6" />
          <h1 className="text-3xl font-bold mb-2">Platform SUV</h1>
          <p className="text-slate-400 mb-8">Enter a Workspace ID to sync your history and active contests globally.</p>
          <form onSubmit={handleLogin} className="space-y-4">
            <input type="text" value={inputTeamId} onChange={(e) => setInputTeamId(e.target.value)} placeholder="e.g. suv-elite" className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-3 focus:outline-none focus:border-blue-500 text-center font-mono text-lg" />
            <button type="submit" className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold py-3 rounded-xl transition-all flex justify-center items-center gap-2">
              <LogIn className="w-5 h-5"/> Enter Workspace
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (appState === 'loading') {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-6">
        <RefreshCw className="w-12 h-12 text-blue-500 animate-spin mb-6"/>
        <h2 className="text-2xl font-bold mb-2">Processing...</h2>
        <p className="text-slate-400 animate-pulse">{loadingText}</p>
      </div>
    );
  }

  if (appState === 'arena' && activeContest) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8 font-sans">
        <div className="max-w-6xl mx-auto flex flex-col md:flex-row justify-between items-center bg-slate-900 p-6 rounded-xl border border-slate-800 mb-8 shadow-lg">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Trophy className="text-blue-500 w-6 h-6"/> Active Contest Area
            </h1>
            <p className="text-slate-400 text-sm mt-1">Workspace: {teamId} | Topic: {TOPICS[activeContest.topic]}</p>
          </div>
          <div className="flex items-center gap-6 mt-4 md:mt-0">
            <div className={`text-3xl font-mono font-bold flex items-center gap-2 ${timeRemaining < 300 ? 'text-red-500 animate-pulse' : 'text-emerald-400'}`}>
              <Clock className="w-6 h-6"/> {formatSecToMin(timeRemaining)}
            </div>
            <button onClick={handleEndContest} className="px-4 py-2 bg-red-900/50 hover:bg-red-900 text-red-300 rounded-lg text-sm transition-colors border border-red-900">
              End Contest
            </button>
          </div>
        </div>

        <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-1 space-y-4">
            <h2 className="text-xl font-bold flex items-center gap-2 border-b border-slate-800 pb-2 mb-4">Problems</h2>
            {activeContest.problems.map((prob) => (
              <a key={`${prob.contestId}${prob.index}`} href={`https://codeforces.com/contest/${prob.contestId}/problem/${prob.index}`} target="_blank" rel="noopener noreferrer" className="block bg-slate-900 border border-slate-800 hover:border-blue-500 hover:bg-slate-800/50 rounded-xl p-4 transition-all group shadow-sm">
                <div className="flex justify-between items-start">
                  <div>
                    <span className="text-blue-500 font-bold text-lg mr-2">{prob.letter}</span>
                    <span className="font-semibold text-slate-200 group-hover:text-blue-400 transition-colors">{prob.name}</span>
                  </div>
                  <ExternalLink className="w-4 h-4 text-slate-500 group-hover:text-blue-400"/>
                </div>
                <div className="mt-3 flex gap-2 flex-wrap">
                  <span className="text-xs font-mono bg-slate-800 text-slate-300 px-2 py-1 rounded">*{prob.rating}</span>
                </div>
              </a>
            ))}
          </div>

          <div className="lg:col-span-2">
             <div className="flex justify-between items-center border-b border-slate-800 pb-2 mb-4">
               <h2 className="text-xl font-bold flex items-center gap-2">Live Standings</h2>
               <button onClick={updateStandings} disabled={isRefreshing} className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-800 text-white rounded-lg text-sm transition-colors shadow-md">
                  <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                  {isRefreshing ? 'Pulling Data...' : 'Sync from CF'}
               </button>
             </div>

             <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-lg">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-950/50 text-slate-400 text-sm">
                        <th className="p-4 font-semibold border-b border-slate-800">Handle</th>
                        {activeContest.problems.map(p => (
                          <th key={p.letter} className="p-4 font-semibold text-center border-b border-slate-800 border-l border-slate-800/50">
                             {p.letter} <span className="text-xs font-normal text-slate-500 block">*{p.rating}</span>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50">
                      {teamData.members.map(handle => (
                        <tr key={handle} className="hover:bg-slate-800/20 transition-colors">
                          <td className="p-4 font-mono font-medium text-slate-200">{handle}</td>
                          {activeContest.problems.map(p => {
                            const pKey = `${p.contestId}${p.index}`;
                            const cellData = activeContest.standings[handle]?.[pKey];
                            return (
                              <td key={pKey} className="p-4 text-center border-l border-slate-800/50">
                                {cellData?.status === 'OK' && (
                                  <div className="flex flex-col items-center">
                                    <span className="text-emerald-500 font-bold flex items-center gap-1">
                                      <CheckCircle2 className="w-4 h-4"/> +{cellData.time}
                                    </span>
                                  </div>
                                )}
                                {cellData?.status === 'WA' && (
                                  <div className="flex flex-col items-center text-red-400">
                                    <XCircle className="w-5 h-5 mb-1 opacity-80"/>
                                    <span className="text-xs font-mono">-{cellData.attempts}</span>
                                  </div>
                                )}
                                {cellData?.status === 'PENDING' && <span className="text-slate-600">-</span>}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
             </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8">
      <div className="max-w-6xl mx-auto space-y-8">
        <div className="bg-gradient-to-r from-blue-900 to-indigo-900 rounded-2xl p-8 border border-blue-800/50 flex justify-between items-center shadow-2xl">
           <div>
             <h1 className="text-3xl font-bold text-white flex items-center gap-3"><Trophy className="w-8 h-8 text-yellow-400"/> Workspace: {teamId}</h1>
             <p className="text-blue-200 mt-2">Intelligent CP Training Engine with Firebase.</p>
           </div>
           <button onClick={() => { setIsAuthenticated(false); localStorage.removeItem('suv_team_id'); }} className="px-4 py-2 bg-slate-950/50 hover:bg-slate-950 rounded-lg text-sm font-medium border border-blue-800/50 transition-colors">Switch Team</button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-1 space-y-8">
            <div className="bg-slate-900 rounded-2xl border border-slate-800 p-6 shadow-lg">
              <h2 className="text-xl font-bold flex items-center gap-2 mb-6 border-b border-slate-800 pb-4"><Users className="w-5 h-5 text-blue-500"/> Team Roster</h2>
              <form onSubmit={addHandle} className="mb-6 flex gap-2">
                <input type="text" value={handleInput} onChange={(e) => setHandleInput(e.target.value)} placeholder="CF Handle..." className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm focus:border-blue-500 outline-none" />
                <button type="submit" className="bg-blue-600 hover:bg-blue-500 px-4 py-2 rounded-lg text-sm font-bold transition-colors">Add</button>
              </form>
              <div className="space-y-4">
                {teamData.members.length === 0 && <p className="text-slate-500 text-sm text-center italic">No members yet.</p>}
                {teamData.members.map(h => {
                  const stats = teamData.ratings[h] || {};
                  return (
                    <div key={h} className="bg-slate-950 border border-slate-800 rounded-xl p-4">
                      <div className="flex justify-between items-center mb-3">
                         <span className="font-mono font-bold text-blue-400 text-lg">{h}</span>
                         <span className="bg-slate-800 px-2 py-1 rounded text-xs font-mono font-bold">Overall: {stats.overall || 1500}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 mt-2 pt-2 border-t border-slate-800/50">
                        <div className="text-xs"><span className="text-slate-500">Math:</span> <span className="float-right font-mono">{stats.topics?.math || 1500}</span></div>
                        <div className="text-xs"><span className="text-slate-500">DP:</span> <span className="float-right font-mono">{stats.topics?.dp || 1500}</span></div>
                        <div className="text-xs"><span className="text-slate-500">Graphs:</span> <span className="float-right font-mono">{stats.topics?.graphs || 1500}</span></div>
                        <div className="text-xs"><span className="text-slate-500">Structs:</span> <span className="float-right font-mono">{stats.topics?.['data structures'] || 1500}</span></div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            <div className="bg-slate-900 rounded-2xl border border-slate-800 p-6 shadow-lg">
               <h2 className="text-xl font-bold flex items-center gap-2 mb-6 border-b border-slate-800 pb-4"><Settings className="w-5 h-5 text-blue-500"/> Generate Contest</h2>
               <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Focus Topic</label>
                    <select value={config.topic} onChange={(e) => setConfig({...config, topic: e.target.value})} className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-sm focus:border-blue-500 outline-none appearance-none">
                      {Object.entries(TOPICS).map(([val, label]) => <option key={val} value={val}>{label}</option>)}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Problems</label>
                      <select value={config.numProblems} onChange={(e) => setConfig({...config, numProblems: Number(e.target.value)})} className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-sm outline-none appearance-none">
                        {[3,4,5,6,7].map(n => <option key={n} value={n}>{n}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Minutes</label>
                      <select value={config.duration} onChange={(e) => setConfig({...config, duration: Number(e.target.value)})} className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-sm outline-none appearance-none">
                        <option value={60}>60 Min</option>
                        <option value={90}>90 Min</option>
                        <option value={120}>120 Min</option>
                      </select>
                    </div>
                  </div>
                  
                  {errorMessage && <div className="p-3 bg-red-950/30 border border-red-900 rounded-lg text-red-400 text-xs">{errorMessage}</div>}
                  
                  <button onClick={generateContest} className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-4 rounded-xl shadow-lg transition-all flex justify-center items-center gap-2 mt-4">
                    <Play className="w-5 h-5"/> Launch Database Arena
                  </button>
               </div>
            </div>
          </div>

          <div className="lg:col-span-2 space-y-8">
             <div className="bg-slate-900 rounded-2xl border border-slate-800 p-6 shadow-lg h-full">
                <h2 className="text-xl font-bold flex items-center gap-2 mb-6 border-b border-slate-800 pb-4"><History className="w-5 h-5 text-blue-500"/> Team History Archive</h2>
                
                {contestHistory.length === 0 ? (
                  <div className="h-64 flex flex-col items-center justify-center text-slate-500">
                    <BarChart2 className="w-12 h-12 mb-4 opacity-20"/>
                    <p>No past contests found in Firebase.</p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {contestHistory.map((contest, i) => (
                      <div key={contest.id} className="bg-slate-950 border border-slate-800 rounded-xl p-5 flex flex-col md:flex-row justify-between items-start md:items-center gap-4 hover:border-slate-700 transition-colors">
                        <div>
                           <div className="flex items-center gap-3 mb-2">
                             <span className="bg-blue-900/50 text-blue-400 text-xs font-bold px-2 py-1 rounded">Match #{contestHistory.length - i}</span>
                             <span className="text-slate-400 text-sm">{new Date(contest.timestamp * 1000).toLocaleDateString()}</span>
                           </div>
                           <h3 className="font-bold text-lg">{TOPICS[contest.topic]} Training</h3>
                           <p className="text-sm text-slate-500 mt-1">{contest.problems.length} Problems • Ratings {contest.problems[0]?.rating} - {contest.problems[contest.problems.length-1]?.rating}</p>
                        </div>
                        
                        <div className="bg-slate-900 border border-slate-800 rounded-lg p-3 w-full md:w-auto">
                           <div className="text-xs font-bold text-slate-500 uppercase mb-2">Rating Impact</div>
                           <div className="flex gap-4">
                             {Object.entries(contest.ratingChanges || {}).map(([handle, delta]) => (
                               <div key={handle} className="text-sm">
                                  <span className="font-mono text-slate-300">{handle}:</span>
                                  <span className={`ml-2 font-bold ${delta > 0 ? 'text-emerald-400' : delta < 0 ? 'text-red-400' : 'text-slate-400'}`}>
                                    {delta > 0 ? '+' : ''}{delta}
                                  </span>
                               </div>
                             ))}
                           </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
             </div>
          </div>
        </div>
      </div>
    </div>
  );
}
