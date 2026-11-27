/* PuttLiga – kjører lokalt uten oppsett; valgfri Firebase-synk for alle telefoner. */
(() => {
  'use strict';
  const APP_KEY = 'puttliga.local.v1';
  const PREF_KEY = 'puttliga.preferences.v1';
  const ROOM_KEY = 'puttliga.room.v1';
  const SDK = '13.4.0';
  const ADMIN_EMAIL = 'tomasoder@gmail.com';
  const COMPETITION_DEFAULTS = Object.freeze({min:5,max:10,attempts:5,firstPoint:1});
  const DEFAULT_LOCAL = () => ({players: [], sessions: [], scores: {}, me: null, activeSessionId: null});
  const el = document.getElementById('app');
  const now = () => Date.now();
  const uid = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, s => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
  const clamp = (n, a, b) => Math.min(b, Math.max(a, Number(n) || a));
  const dateShort = (time) => time ? new Intl.DateTimeFormat('nb-NO', {day:'numeric', month:'short', year:'numeric'}).format(new Date(time)) : '–';
  const dateTime = (time) => time ? new Intl.DateTimeFormat('nb-NO', {day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}).format(new Date(time)) : '–';
  const percent = (hit, total) => total ? Math.round(100 * hit / total) : 0;
  const colorIndex = (id) => [...String(id)].reduce((a,c)=>a+c.charCodeAt(0),0) % 6;
  const readLocal = () => {try {return {...DEFAULT_LOCAL(), ...JSON.parse(localStorage.getItem(APP_KEY) || '{}')};} catch {return DEFAULT_LOCAL();}};
  let local = readLocal();
  let prefs = (() => {try {return JSON.parse(localStorage.getItem(PREF_KEY) || '{}')} catch {return {}}})();
  const state = {
    tab:'home', mode:'local', roomId:null, room:null, players:local.players, sessions:local.sessions, scores:local.scores,
    me:local.me, activeSessionId:local.activeSessionId, selectedDistance:null, inspectId:null,
    modal:null, draft:null, busy:false, toast:null, cloudReady:false, cloudError:'', net:'offline',
    authReady:false, authTab:'login', account:null, profile:null, pendingSignupName:'',
    personalSessions:[], personalScores:{}, privateActiveId:null, statsDistance:null, statsFilter:'all', pendingRoom:new URL(location.href).searchParams.get('rom'),
    competitionDefaults:{...COMPETITION_DEFAULTS}, adminData:{rooms:[],hallSessions:[],users:[],personalSessions:[]},adminLoading:false,adminLoaded:false,
  };
  let firebase = null, app = null, auth = null, db = null;
  let unsubs = [], scoreUnsubs = new Map(), personalUnsubs=[],settingsUnsub=null;
  const cloudAvailable = () => !!window.PUTT_FIREBASE_CONFIG;
  const adminEmailAccount = () => (state.account?.email || '').trim().toLowerCase() === ADMIN_EMAIL;
  const isAdmin = () => adminEmailAccount() && state.account?.emailVerified === true; // Security is enforced again in Firestore rules.
  const adminSettingRef = () => firebase.doc(db,'appSettings','competition');
  const isHost = () => state.mode !== 'cloud' || (!!state.room && state.room.ownerUid === auth?.currentUser?.uid);
  const canShoot = () => !!currentPlayer();
  const players = () => state.players || [];
  const sessions = () => (state.sessions || []).slice().sort((a,b) => b.createdAt-a.createdAt);
  const currentPlayer = () => players().find(p => p.id === state.me);
  const currentSession = () => state.sessions.find(s => s.id === state.activeSessionId && s.status === 'active') || null;
  const sessionById = (id) => state.sessions.find(s => s.id === id);
  const shotsFor = (sid, pid) => state.scores[`${sid}::${pid}`]?.shots || (state.account && pid === state.account.uid ? state.personalScores[`${sid}::${pid}`]?.shots : null) || {}; 
  const allShots = (s,pid) => s.distances.flatMap(d => shotsFor(s.id,pid)[String(d.meters)] || []);
  const statsFor = (s, pid) => {
    const shots = allShots(s, pid);
    const hits = shots.reduce((n,v) => n + (v===1 ? 1 : 0),0);
    let points=0;
    for (const d of s.distances) points += (shotsFor(s.id,pid)[String(d.meters)] || []).reduce((n,v)=>n+(v===1?d.points:0),0);
    return {hits, attempts:shots.length, points, pct:percent(hits,shots.length), total:s.distances.length*s.attempts};
  };
  const isParticipant = (s,pid) => allShots(s,pid).length > 0;
  const historySessions = () => state.account ? state.personalSessions.slice().sort((a,b) => b.createdAt-a.createdAt) : sessions();
  function persistLocal() {
    if (state.mode !== 'local') return;
    local = {players:state.players,sessions:state.sessions,scores:state.scores,me:state.me,activeSessionId:state.activeSessionId};
    try {localStorage.setItem(APP_KEY, JSON.stringify(local))} catch {toast('Nettleseren kunne ikke lagre data. Eksporter en sikkerhetskopi.',true)}
  }
  function savePrefs() {try {localStorage.setItem(PREF_KEY,JSON.stringify(prefs))} catch {}}
  function toast(text, error=false) {state.toast={text,error};render();clearTimeout(toast.timer);toast.timer=setTimeout(()=>{state.toast=null;render()},4200);}
  function bar(value,max=100,accent=false) {return `<div class="track"><div class="fill ${accent?'accent':''}" style="width:${clamp(value/max*100,0,100)}%"></div></div>`}
  const personColor = id => ['#c7fb72','#74b8fe','#f7ab71','#dd99ff','#7ee6d1','#ff8ab0'][colorIndex(id)];
  function avatar(p, small=false) {return `<span class="avatar ${small?'sm':''}" style="--avatar:${personColor(p.id)}">${escapeHtml(p.name.slice(0,2).toUpperCase())}</span>`}
  function tag(type) {return `<span class="tag ${type==='competition'?'orange':''}">${type==='competition'?'KONKURRANSE':'TRENING'}</span>`}
  function configSummary(s) {return `${s.distances[0]?.meters || 5}–${s.distances.at(-1)?.meters || 10} m <span class="sep">·</span> ${s.attempts} putter per avstand`}
  function playerLabel() {return currentPlayer()?.name || 'Velg spiller'}
  function empty(icon,title,desc,action='') {return `<div class="empty"><div class="empty-icon">${icon}</div><h3>${title}</h3><p>${desc}</p>${action}</div>`}
  function button(action,label,kind='primary',icon='',attrs='') {return `<button type="button" class="btn ${kind}" data-action="${action}" ${attrs}>${icon?`<span aria-hidden="true">${icon}</span>`:''}${label}</button>`}
  function metric(label,value,sub='',suffix='') {return `<div class="metric"><div class="metric-label">${label}</div><div class="metric-number">${value}${suffix?`<span>${suffix}</span>`:''}</div>${sub?`<div class="metric-sub">${sub}</div>`:''}</div>`}
  function nav() {
    const tabs=[['home','⌂','Hjem'],['putt','◎','Putt'],['ranking','▤','Tavle'],['progress','↗','Utvikling'],['more','☷','Mer']];
    return `<nav class="bottom-nav" aria-label="Hovedmeny">${tabs.map(([key,ic,label])=>`<button class="nav-item ${state.tab===key?'active':''}" data-action="tab" data-tab="${key}" aria-label="${label}" ${state.tab===key?'aria-current="page"':''}><span class="nav-icon">${ic}</span><span>${label}</span></button>`).join('')}</nav>`;
  }
  function renderHeader() {
    const cloud = state.mode === 'cloud';
    const account = !!state.account;
    const label = cloud ? 'FELLESROM' : (account ? 'MIN KONTO' : 'LOKALT');
    return `<header class="topbar"><div class="top-inner"><button class="brand" data-action="tab" data-tab="home"><span class="brand-mark">◎</span><span><strong>PUTT<span class="brand-light">LIGA</span></strong><small>DISCGOLF · PUTTETRENING</small></span></button>
      <div class="header-right">${isAdmin()?`<button type="button" class="room-pill admin-pill" data-action="open-admin">⚙ Admin</button>`:''}<span class="state-pill ${account?'online':''}"><i></i>${label}</span>${cloud?`<button class="room-pill" data-action="share">${escapeHtml(state.roomId)} <span>↗</span></button>`:''}</div></div></header>`;
  }
  function renderHome() {
    const active=currentSession(), own=currentPlayer();
    const lifetime=historySessions().reduce((m,s)=>{if(own){const x=statsFor(s,own.id);m.hits+=x.hits;m.putts+=x.attempts;m.points+=x.points;}return m},{hits:0,putts:0,points:0});
    const recent=sessions().slice(0,4);
    return `<section class="hero"><div class="eyebrow">KLAR FOR Å TREFFE?</div><h1>Én putt<br><em>av gangen.</em></h1><p>Registrer hver putt. Utfordre gjengen. Se fremgangen svart på hvitt.</p>
      <div class="hero-actions">${button(active?'open-active':'new-session',active?'Fortsett økta':'Start ny økt','bright',active?'→':'＋')}${state.mode==='personal'?button('create-room','Opprett fellesrom','ghost','↗'):state.mode==='cloud'?button('leave-room','Tilbake til min trening','ghost','↩'):''}</div><div class="hero-decoration"><div class="target t1"></div><div class="target t2"></div><div class="target t3"></div><div class="disc"></div></div></section>
      ${!own?`<div class="notice"><div class="notice-icon">✦</div><div><strong>Hvem er du?</strong><p>${state.mode==='cloud'?'Skriv inn navnet ditt for å bli med i rommet.':'Legg til første spiller for å begynne å registrere putter.'}</p></div>${button('add-player','Legg til','small')}</div>`:`<div class="welcome-row"><div>${avatar(own)}<span><small>DIN PROFIL</small><strong>${escapeHtml(own.name)}</strong></span></div>${state.mode==='local'?button('switch-player','Bytt spiller','text'):''}</div>`}
      <div class="metrics">${metric('PUTTER',lifetime.putts,'Totalt registrert')}${metric('TREFFPROSENT',percent(lifetime.hits,lifetime.putts),'Alle økter','%')}${metric('POENG',lifetime.points,'I alle økter')}</div>
      ${active?`<section class="section"><div class="section-head"><h2>Pågående økt</h2><span class="live-badge">● LIVE</span></div>${sessionCard(active,true)}</section>`:''}
      <section class="section"><div class="section-head"><h2>Siste økter</h2>${button('tab','Se alle','link','', 'data-tab="ranking"')}</div>${recent.length?`<div class="session-list">${recent.map(s=>sessionCard(s,false)).join('')}</div>`:empty('◎','Ingen økter ennå','Start en treningsøkt eller en konkurranse for å samle resultater.',button('new-session','Opprett første økt'))}</section>
      ${state.mode==='local'?`<div class="info-strip"><span>⌁</span><p>Du bruker appen lokalt. ${cloudAvailable()?'Opprett et fellesrom for live resultater på flere telefoner.':'Aktiver Firebase hvis alle skal bruke hver sin telefon og se resultatene live.'}</p><button data-action="tab" data-tab="more">Les mer →</button></div>`:''}`;
  }
  function sessionCard(s, isActive=false) {
    const own=currentPlayer()?statsFor(s,state.me):{hits:0,attempts:0,points:0,pct:0};
    return `<button class="session-card ${isActive?'active-card':''}" data-action="${isActive?'open-active':'inspect'}" data-id="${escapeHtml(s.id)}">
      <span class="session-mark">${s.type==='competition'?'🏆':'◎'}</span><span class="session-info"><strong>${escapeHtml(s.title)}</strong><small>${dateShort(s.createdAt)} · ${configSummary(s)}</small><span class="session-tags">${tag(s.type)} ${s.status==='active'?'<span class="tag green">PÅGÅR</span>':''}</span></span>
      <span class="session-right"><strong>${s.type==='competition'?own.points+' p':own.pct+'%'}</strong><small>${own.hits}/${own.attempts} treff</small><span>›</span></span></button>`;
  }
  function renderPutt() {
    const s=currentSession();
    if(!s) return `<div class="page-heading"><div class="eyebrow">REGISTRERING</div><h1>Putteøkta</h1></div>${empty('◎','Ingen aktiv økt','Start en ny treningsøkt eller konkurranse, og registrer treff og bom på hver avstand.',isHost()?button('new-session','Ny økt'):'' )}`;
    if(!currentPlayer()) return `<div class="page-heading"><div class="eyebrow">REGISTRERING</div><h1>${escapeHtml(s.title)}</h1></div>${empty('◉','Bli med i økta','Velg navn før du begynner å registrere putter.',button('add-player','Legg til spiller'))}`;
    const d=s.distances.find(x=>x.meters===state.selectedDistance) || s.distances[0];
    const shots=shotsFor(s.id,state.me)[String(d.meters)] || [];
    const hit=shots.reduce((n,v)=>n+(v===1?1:0),0), left=s.attempts-shots.length;
    const mine=statsFor(s,state.me);
    const finished=mine.attempts>=mine.total;
    return `<div class="page-heading compact"><div><div class="eyebrow">${s.type==='competition'?'KONKURRANSE · REGISTRERING':'TRENING · REGISTRERING'}</div><h1>${escapeHtml(s.title)}</h1><div class="muted">${configSummary(s)}</div></div><span class="live-badge">● LIVE</span></div>
      ${state.mode==='local'?`<div class="for-player"><span>REGISTRER FOR</span><button data-action="switch-player">${avatar(currentPlayer(),true)} <strong>${escapeHtml(playerLabel())}</strong> <span>⌄</span></button></div>`:`<div class="for-player"><span>REGISTRER FOR</span><div>${avatar(currentPlayer(),true)} <strong>${escapeHtml(playerLabel())}</strong></div></div>`}
      <div class="card panel-distance"><div class="field-label">VELG AVSTAND</div><div class="distance-scroller">${s.distances.map(x=>{const a=shotsFor(s.id,state.me)[String(x.meters)]||[]; return `<button class="distance-tile ${x.meters===d.meters?'selected':''} ${a.length===s.attempts?'complete':''}" data-action="distance" data-distance="${x.meters}"><strong>${x.meters}<span>m</span></strong><small>${a.length}/${s.attempts} ${a.length===s.attempts?'✓':''}</small></button>`}).join('')}</div></div>
      <div class="scoring-card"><div class="scoring-top"><span>AVSTAND ${d.meters} METER</span><span class="points-chip">${d.points} ${d.points===1?'POENG':'POENG'} / TREFF</span></div><div class="shot-count"><span>${hit}</span><span class="slash">/</span><span>${shots.length}</span></div><div class="shot-description">TREFF AV REGISTRERTE PUTTER</div>${bar(shots.length,s.attempts,true)}<div class="shot-bubbles">${Array.from({length:s.attempts},(_,i)=>`<span title="${i+1}. putt" class="bubble ${i<shots.length?(shots[i]?'hit':'miss'):'empty-bubble'}">${i<shots.length?(shots[i]?'✓':'×'):''}</span>`).join('')}</div>
      <div class="hit-buttons"><button data-action="shot" data-hit="1" class="hit-btn yes" ${left<=0?'disabled':''}><span class="hit-icon">✓</span><span><strong>TREFF</strong><small>+ ${d.points} poeng</small></span></button><button data-action="shot" data-hit="0" class="hit-btn no" ${left<=0?'disabled':''}><span class="hit-icon">×</span><span><strong>BOM</strong><small>0 poeng</small></span></button></div>
      <div class="scoring-bottom"><span>${left?`${left} ${left===1?'putt':'putter'} igjen på ${d.meters} m`:'✓ Ferdig på denne avstanden'}</span><button data-action="undo" ${shots.length?'':'disabled'}>↶ Angre siste</button></div></div>
      <div class="session-summary"><div><small>DIN TOTALSCORE</small><strong>${s.type==='competition'?`${mine.points} <span>poeng</span>`:`${mine.pct}<span>% treff</span>`}</strong></div><div><small>PUTTER FULLFØRT</small><strong>${mine.attempts}<span>/${mine.total}</span></strong></div></div>
      ${finished?`<div class="notice success"><span class="notice-icon">✓</span><div><strong>Du er ferdig med økta!</strong><p>Du kan se resultatene på tavla mens resten fullfører.</p></div></div>`:''}
      <div class="foot-actions">${button('tab','Se resultatliste','secondary','▤','data-tab="ranking"')}${isHost()?button('finish-session','Avslutt økta','outline','✓'):''}</div>`;
  }
  function sortedResults(s) {
    const rows=players().map(p=>({player:p,score:statsFor(s,p.id)})).filter(r=>r.score.attempts>0);
    rows.sort((a,b)=>s.type==='competition'?(b.score.points-a.score.points || b.score.pct-a.score.pct || b.score.hits-a.score.hits):(b.score.pct-a.score.pct || b.score.hits-a.score.hits || b.score.points-a.score.points));
    return rows;
  }
  function renderBoard() {
    const s=sessionById(state.inspectId)||currentSession()||sessions()[0];
    return `<div class="page-heading"><div class="eyebrow">OVERSIKT</div><h1>Resultattavla<span class="accent-dot">.</span></h1><p>Se poeng, treff og hvem som leder.</p></div>
      ${s?`<div class="section-head board-select"><h2>${escapeHtml(s.title)}</h2>${s.status==='active'?'<span class="live-badge">● LIVE</span>':''}</div>
      <div class="board-sub">${tag(s.type)} <span>${configSummary(s)}</span></div>
      ${sortedResults(s).length?`<div class="leaderboard">${sortedResults(s).map((r,i)=>`<div class="leader-row ${r.player.id===state.me?'mine':''}"><div class="rank ${i===0?'first':''}">${i===0?'★':i+1}</div>${avatar(r.player,true)}<div class="leader-name"><strong>${escapeHtml(r.player.name)} ${r.player.id===state.me?'<span class="you">DEG</span>':''}</strong><small>${r.score.hits}/${r.score.attempts} treff · ${r.score.pct}%</small></div><div class="leader-points"><strong>${s.type==='competition'?r.score.points:r.score.pct}</strong><small>${s.type==='competition'?'POENG':'%'}</small></div></div>`).join('')}</div>`:empty('▤','Ingen resultater ennå','Resultatlisten fylles opp så snart noen registrerer putter.')}
      ${s.type==='competition'?`<div class="scoring-info"><strong>Poeng per avstand</strong><div>${s.distances.map(d=>`<span>${d.meters}m <b>${d.points}p</b></span>`).join('')}</div></div>`:''}
      <div class="section-head history-heading"><h2>Alle økter</h2></div><div class="session-list">${sessions().map(x=>sessionCard(x,x.id===state.activeSessionId)).join('')}</div>`:
      empty('▤','Ingen konkurranser ennå','Når dere har startet en økt, vil poeng og resultater dukke opp her.',isHost()?button('new-session','Start en økt'):'')}`;
  }
  function graph(points) {
    if(!points.length)return '';
    const width=550,height=165,L=32,R=18,T=20,B=30,innerW=width-L-R,innerH=height-T-B;
    const xy=points.map((p,i)=>[L+(points.length===1?innerW/2:i/(points.length-1)*innerW),T+(100-p.pct)/100*innerH]);
    const coords=xy.map(v=>v.join(',')).join(' ');
    return `<div class="chart-wrap"><svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Utvikling i treffprosent for de siste øktene">${[0,50,100].map(p=>`<line x1="${L}" x2="${width-R}" y1="${T+(100-p)/100*innerH}" y2="${T+(100-p)/100*innerH}" stroke="#354051" stroke-dasharray="4 5"/><text x="2" y="${T+(100-p)/100*innerH+4}" fill="#8d9bab" font-size="11">${p}%</text>`).join('')}<polyline points="${coords}" stroke="#c7fb72" fill="none" stroke-width="3.2" stroke-linejoin="round" stroke-linecap="round"/>${xy.map(([x,y])=>`<circle cx="${x}" cy="${y}" r="4.5" fill="#c7fb72" stroke="#101722" stroke-width="2"/>`).join('')}${xy.map(([x],i)=>`<text x="${x}" y="${height-5}" text-anchor="middle" font-size="10" fill="#94a1ae">${i+1}</text>`).join('')}</svg></div>`;
  }
  function renderProgress() {
    const me=currentPlayer();
    if(!me) return `<div class="page-heading"><div class="eyebrow">STATISTIKK</div><h1>Din utvikling<span class="accent-dot">.</span></h1></div>${empty('↗','Ingen spiller valgt','Legg til eller velg en spiller for å følge progresjonen.',button('add-player','Legg til spiller'))}`;

    // Beregn alltid fra registrerte putter (treff=1, bom=0), aldri planlagt antall.
    // Historiens skyøkter ligger på spillerens konto. Dermed teller også deltakelse i fellesrom.
    const allPlayed=historySessions().filter(s=>statsFor(s,me.id).attempts>0).sort((a,b)=>a.createdAt-b.createdAt);
    const filter=state.statsFilter;
    const played=allPlayed.filter(s=>filter==='all'||s.type===filter);
    const total=played.reduce((acc,s)=>{const x=statsFor(s,me.id);acc.h+=x.hits;acc.n+=x.attempts;return acc;},{h:0,n:0});
    const byDistance=new Map();
    for(const s of played){
      for(const d of s.distances){
        const arr=shotsFor(s.id,me.id)[String(d.meters)]||[];
        if(!arr.length)continue;
        const hits=arr.filter(v=>v===1).length;
        if(!byDistance.has(d.meters))byDistance.set(d.meters,{meters:d.meters,hits:0,attempts:0,rounds:[]});
        const entry=byDistance.get(d.meters);
        entry.hits+=hits;entry.attempts+=arr.length;
        entry.rounds.push({id:s.id,title:s.title,date:s.createdAt,type:s.type,hits,attempts:arr.length,pct:percent(hits,arr.length),points:hits*d.points});
      }
    }
    const distances=[...byDistance.keys()].sort((a,b)=>a-b);
    const selected=byDistance.get(distances.includes(state.statsDistance)?state.statsDistance:(distances.includes(5)?5:distances[0]));
    const filters=[['all','Alle økter'],['training','Trening'],['competition','Konkurranse']];
    const filterUi=`<div class="stats-filters" role="group" aria-label="Filtrer økter">${filters.map(([key,label])=>`<button type="button" data-action="stats-filter" data-filter="${key}" class="${filter===key?'active':''}" aria-pressed="${filter===key}">${label}</button>`).join('')}</div>`;
    const metricRow=`<div class="metrics">${metric('ØKTER',played.length,'Med registrerte putter')}${metric('TREFF',total.h,`Av ${total.n} putter`)}${metric('TOTALT',total.n?percent(total.h,total.n)+'%':'–','Alle avstander')}</div>`;
    const summaryCards=distances.map(m=>{
      const d=byDistance.get(m),pct=percent(d.hits,d.attempts),active=selected?.meters===m;
      return `<button type="button" class="distance-stat-card ${active?'is-selected':''}" data-action="stats-distance" data-distance="${m}" aria-pressed="${active}" aria-label="Vis statistikk for ${m} meter">
        <div class="distance-stat-top"><strong>${m} <span>meter</span></strong><span>${d.rounds.length} ${d.rounds.length===1?'økt':'økter'}</span></div>
        <div class="distance-stat-pct">${pct}<span>%</span></div>
        <div class="distance-stat-count">${d.hits} treff · ${d.attempts-d.hits} bom · ${d.attempts} putter</div>
        ${bar(pct)}<div class="distance-stat-action">${active?'Valgt avstand ✓':'Se detaljer →'}</div>
      </button>`;
    }).join('');
    const rounds=selected?.rounds || [];
    const recent=rounds.slice(-5),recentH=recent.reduce((a,r)=>a+r.hits,0),recentN=recent.reduce((a,r)=>a+r.attempts,0);
    // "Beste" krever minst tre registreringer, ellers kan én tilfeldig treff gi en misvisende rekord.
    const qualified=rounds.filter(r=>r.attempts>=3);
    const best=qualified.length?qualified.reduce((a,b)=>b.pct>a.pct || (b.pct===a.pct && b.attempts>a.attempts)?b:a):null;
    const latest=rounds.at(-1);
    const graphPoints=rounds.slice(-10).map(r=>({pct:r.pct,name:r.title}));
    return `<div class="page-heading"><div class="eyebrow">STATISTIKK</div><h1>Din utvikling<span class="accent-dot">.</span></h1><p>Se nøyaktig hvordan du putter fra hver enkelt avstand.</p></div>
      <div class="welcome-row slim">${avatar(me)}<span><small>STATISTIKK FOR</small><strong>${escapeHtml(me.name)}</strong></span>${state.mode==='local'?button('switch-player','Bytt','text'):''}</div>
      <section class="section"><div class="section-head"><h2>Velg økttype</h2></div>${filterUi}</section>
      ${metricRow}
      ${played.length?`
      <section class="section"><div class="section-head"><h2>Treffprosent per avstand</h2><span class="light-label">TRYKK PÅ EN AVSTAND</span></div><div class="distance-stat-grid">${summaryCards}</div></section>
      <section class="section"><div class="section-head"><h2>Detaljer: ${selected.meters} meter</h2><span class="light-label">${rounds.length} ØKTER</span></div>
        <div class="stats-detail-metrics">
          <div><small>ALLE PUTTER</small><strong>${percent(selected.hits,selected.attempts)}%</strong><span>${selected.hits}/${selected.attempts} treff</span></div>
          <div><small>SISTE ${recent.length} ${recent.length===1?'ØKT':'ØKTER'}</small><strong>${recentN?percent(recentH,recentN)+'%':'–'}</strong><span>${recentH}/${recentN} treff</span></div>
          <div><small>BESTE ØKT</small><strong>${best?best.pct+'%':'–'}</strong><span>${best?`${best.hits}/${best.attempts} treff`:'Minst 3 putter'}</span></div>
        </div>
        <div class="card chart-card"><div class="stats-chart-heading"><strong>Utvikling på ${selected.meters} meter</strong><small>Siste ${graphPoints.length} ${graphPoints.length===1?'økt':'økter'}</small></div>
          ${graph(graphPoints)}<div class="chart-note">Hvert punkt er treffprosenten på ${selected.meters} meter i én økt (fra eldst til nyest). Antall putter kan variere mellom øktene.</div>
        </div>
        <div class="card distance-history"><h3>Økt for økt · ${selected.meters} meter</h3><div class="stats-table-wrap"><table class="stats-table"><thead><tr><th>Økt</th><th>Treff</th><th>Bom</th><th>Treff %</th></tr></thead><tbody>${rounds.slice().reverse().map(r=>`<tr><td><strong>${escapeHtml(r.title)}</strong><small>${dateShort(r.date)} · ${r.type==='competition'?'Konkurranse':'Trening'}</small></td><td>${r.hits}/${r.attempts}</td><td>${r.attempts-r.hits}</td><td><span class="stats-pct-pill">${r.pct}%</span></td></tr>`).join('')}</tbody></table></div></div>
      </section>
      <section class="section"><div class="section-head"><h2>Samlet treffprosent</h2><span class="light-label">ALLE AVSTANDER</span></div><div class="card chart-card">${graph(played.slice(-10).map(s=>statsFor(s,me.id)))}<div class="chart-note">Dette er totalprosenten for hver økt. Bruk avstandsvalgene over for å sammenligne samme meter over tid.</div></div></section>
      `:empty('↗',filter==='all'?'Progresjonen starter her':'Ingen økter i denne kategorien',filter==='all'?'Registrer noen putter. Da får du tall og utvikling for hver avstand.':'Velg «Alle økter» eller registrer putter i denne økttypen.',filter==='all'?button('new-session','Start trening'):'')}`;
  }
  function renderMore() {
    const cloud=state.mode==='cloud',account=!!state.account;
    return `<div class="page-heading"><div class="eyebrow">INNSTILLINGER</div><h1>Gjengen & appen<span class="accent-dot">.</span></h1><p>Spillere, deling, data og konkurranser.</p></div>
    ${account?`<section class="section"><div class="section-head"><h2>Min konto</h2></div><div class="card share-panel"><p><strong>${escapeHtml(state.profile?.name||'Spiller')}</strong><br>${escapeHtml(state.account.email||'')}</p><div class="button-wrap">${button('edit-name','Endre navn','secondary')}${button('sign-out','Logg ut','outline')}</div><small class="privacy-note">Egen treningshistorikk er knyttet til kontoen. Administratoren kan administrere og slette økter ved behov.</small></div></section>`:''}
    ${isAdmin()?`<section class="section"><div class="section-head"><h2>Administrator</h2></div><div class="card share-panel"><p>Du kan administrere hallkonkurranser, slette økter og endre standardoppsett.</p>${button('open-admin','⚙ Admin-innstillinger','primary')}</div></section>`:adminEmailAccount()?`<section class="section"><div class="section-head"><h2>Bekreft e-post for administrator</h2></div><div class="card share-panel"><p>Bekreft at du eier ${ADMIN_EMAIL} før du får administratortilgang. Dette beskytter dataene til alle spillerne.</p><div class="button-wrap">${button('send-admin-verify','Send bekreftelsesepost','primary')}${button('refresh-admin-verify','Jeg har bekreftet e-posten','outline')}</div></div></section>`:''}
    ${cloud?`<section class="section"><div class="section-head"><h2>Spillere i rommet</h2></div><div class="card members">${players().map(p=>`<div class="member-row">${avatar(p,true)}<div><strong>${escapeHtml(p.name)}</strong><small>${p.id===state.me?'Din profil':'Med i rommet'}</small></div></div>`).join('')}</div></section>`:(!account?`<section class="section"><div class="section-head"><h2>Lokale spillere</h2>${button('add-player','+ Spiller','small')}</div><div class="card members">${players().map(p=>`<div class="member-row">${avatar(p,true)}<div><strong>${escapeHtml(p.name)}</strong></div></div>`).join('')}</div></section>`:'')}
    <section class="section"><div class="section-head"><h2>Spill sammen</h2></div><div class="card share-panel">${cloud?`<span class="field-label">ROMKODE</span><div class="big-code">${escapeHtml(state.roomId)}</div><p>Del koden eller lenken. Alle registrerer sine putter på hver sin telefon, og resultatene oppdateres automatisk.</p><div class="button-wrap">${button('share','Del invitasjon','primary','↗')}${button('leave-room','Tilbake til min trening','outline')}</div>`:
      `<h3>${account?'Konkurranse med gjengen':'Lokal trening'}</h3><p>${account?'Lag et fellesrom eller bli med via en romkode. Du beholder din personlige historikk.':'Logg inn for å lagre på nett og spille på flere telefoner.'}</p>${account?`<div class="button-wrap">${button('create-room','Opprett fellesrom','primary','＋')}${button('join-room-modal','Bli med via kode','outline')}</div>`:`${button('login','Logg inn','primary')}`}`}</div></section>
    <section class="section"><div class="section-head"><h2>Eksport</h2></div><div class="card export-panel"><div class="export-item"><div><strong>Last ned CSV</strong><p>Resultatene du ser i appen, klar for Excel.</p></div>${button('export-csv','CSV ↓','small-ghost')}</div>${!account?`<div class="export-item"><div><strong>Lokal sikkerhetskopi</strong><p>Lagre data fra denne nettleseren.</p></div>${button('export-json','JSON ↓','small-ghost')}</div><div class="export-item"><div><strong>Gjenopprett lokal fil</strong></div>${button('import-json','Importer','small-ghost')}</div>`:''}</div></section>
    <div class="about">PUTTLIGA <span>2.0</span><p>Din utvikling. Deres konkurranse. ◎</p></div>`;
  }
  function renderAdmin(){
    if(!isAdmin())return empty('⚙','Ingen administratortilgang','Denne siden krever bekreftet administratorkonto.');
    const d=state.adminData;
    const c=state.competitionDefaults;
    const hall=d.hallSessions.slice().sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));
    const personal=d.personalSessions.slice().sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));
    const hallRows=hall.map(s=>`<div class="admin-record"><div><strong>${escapeHtml(s.title||'Konkurranse')}</strong><small>${dateShort(s.createdAt)} · Rom ${escapeHtml(s.roomId)} · ${s.status==='active'?'Pågår':'Avsluttet'}</small></div><div class="admin-actions">${button('admin-rename','Gi nytt navn','small-ghost','',`data-room="${escapeHtml(s.roomId)}" data-id="${escapeHtml(s.id)}"`)}${button('admin-confirm-delete','Slett','danger','',`data-kind="hall" data-room="${escapeHtml(s.roomId)}" data-id="${escapeHtml(s.id)}"`)}</div></div>`).join('');
    const personalRows=personal.map(s=>`<div class="admin-record"><div><strong>${escapeHtml(s.title||'Økt')}</strong><small>${dateShort(s.createdAt)} · ${escapeHtml(s.playerName||'Spiller')} · ${s.sourceRoom?'Kopi av halløkt':'Egentrening'}</small></div><div class="admin-actions">${button('admin-confirm-delete','Slett','danger','',`data-kind="personal" data-owner="${escapeHtml(s.ownerUid)}" data-id="${escapeHtml(s.id)}"`)}</div></div>`).join('');
    return `<div class="page-heading"><div class="eyebrow">KUN ADMINISTRATOR</div><h1>Admin-innstillinger<span class="accent-dot">.</span></h1><p>Disse valgene er låst til bekreftet ${ADMIN_EMAIL}. Sletting påvirker ekte data i Firebase.</p></div>
      <div class="admin-banner">🔒 Administrator bekreftet · ${escapeHtml(state.account.email)}</div>
      <section class="section"><div class="section-head"><h2>Standardoppsett for hallkonkurranser</h2></div><div class="card share-panel"><p>Brukes som startverdier ved nye konkurranser i fellesrom. Spillere kan fortsatt velge avstander og poeng for sin egen runde.</p>
      <form id="admin-defaults-form" class="admin-defaults"><label>Fra meter<select name="min">${Array.from({length:11},(_,i)=>i+3).map(n=>`<option value="${n}" ${n===c.min?'selected':''}>${n} m</option>`).join('')}</select></label>
      <label>Til meter<select name="max">${Array.from({length:13},(_,i)=>i+3).map(n=>`<option value="${n}" ${n===c.max?'selected':''}>${n} m</option>`).join('')}</select></label>
      <label>Putter per avstand<select name="attempts">${[3,5,10,15,20,30].map(n=>`<option value="${n}" ${n===c.attempts?'selected':''}>${n}</option>`).join('')}</select></label>
      <label>Poeng for korteste avstand<input name="firstPoint" type="number" min="0" max="90" step="1" required value="${c.firstPoint}"></label>
      <button type="submit" class="btn primary full">Lagre standardoppsett</button></form></div></section>
      <section class="section"><div class="section-head"><h2>Hallkonkurranser</h2>${button('admin-refresh','Oppdater liste','small-ghost','↻')}</div><div class="card admin-list">${state.adminLoading?'<p>Laster hallkonkurranser og spillerøkter …</p>':hallRows||'<p>Ingen hallkonkurranser registrert.</p>'}</div><p class="admin-help">Når du sletter en hallkonkurranse fjernes også registrerte putter og de tilhørende personlige kopiene for deltakerne. Dette kan ikke angres.</p></section>
      <section class="section"><div class="section-head"><h2>Alle spillerøkter</h2></div><div class="card admin-list">${state.adminLoading?'<p>Laster …</p>':personalRows||'<p>Ingen personlige økter registrert.</p>'}</div><p class="admin-help">Sletter du kun en personlig kopi av en hallkonkurranse, slettes ikke resultatet på den felles poengtavlen.</p></section>
      <div class="button-wrap">${button('tab','Tilbake til Mer','outline','↩','data-tab="more"')}</div>`;
  }
  function renderAuthPage(){
    const register=state.authTab==='register',reset=state.authTab==='reset';
    return `<header class="topbar"><div class="top-inner"><div class="brand"><span class="brand-mark">◎</span><span><strong>PUTT<span class="brand-light">LIGA</span></strong><small>DISCGOLF · PUTTETRENING</small></span></div></div></header>
      <main class="auth-wrap"><div class="auth-intro"><div class="eyebrow">DIN PERSONLIGE PUTTEAPP</div><h1>Én putt.<br><em>Bedre hver dag.</em></h1><p>Følg din egen utvikling, tren når du vil, og konkurrer live mot gjengen i hallen.</p></div><div class="card auth-card"><h2>${reset?'Tilbakestill passord':register?'Opprett spillerkonto':'Velkommen tilbake'}</h2><p>${reset?'Vi sender deg en lenke for å lage nytt passord.':register?'Resultatene lagres på din egen konto.':'Logg inn for å fortsette treningen.'}</p>
      <form id="auth-form" class="auth-form">${register?`<label for="auth-name">Visningsnavn</label><input id="auth-name" name="name" maxlength="28" required placeholder="F.eks. Tom André" autocomplete="nickname"/>`:''}<label for="auth-email">E-post</label><input id="auth-email" name="email" type="email" required autocomplete="email" placeholder="deg@eksempel.no"/>${!reset?`<label for="auth-password">Passord</label>`:''}${!reset?`<input id="auth-password" name="password" type="password" minlength="6" required autocomplete="${register?'new-password':'current-password'}" placeholder="Minst 6 tegn"/>`:''}<button type="submit" class="btn primary full">${reset?'Send tilbakestillingslenke':register?'Opprett konto':'Logg inn'} →</button></form>
      <div class="auth-switch">${reset?`${button('auth-login','Tilbake til innlogging','text')}`:register?`Har du konto? ${button('auth-login','Logg inn','text')}`:`Ny spiller? ${button('auth-register','Opprett konto','text')}<div>${button('auth-reset','Glemt passord?','text')}</div>`}</div></div></main>
      ${state.toast?`<div class="toast ${state.toast.error?'error':''}">${escapeHtml(state.toast.text)}</div>`:''}${state.busy?'<div class="busy-cover"><div class="spinner"></div></div>':''}`;
  }
  function newDraft() {
    const values=state.mode==='cloud'?state.competitionDefaults:COMPETITION_DEFAULTS;
    return {type:state.mode==='personal'?'training':'competition',title:`${state.mode==='personal'?'Puttetrening':'Hallkonkurranse'} ${new Intl.DateTimeFormat('nb-NO',{day:'numeric',month:'short'}).format(new Date())}`,attempts:values.attempts,min:values.min,max:values.max,firstPoint:values.firstPoint,points:{}};
  }
  function draftDistances() {
    const d=state.draft || newDraft(),dist=[];
    for(let m=Number(d.min);m<=Number(d.max);m++){dist.push({meters:m,points:Number.isFinite(Number(d.points[m]))?Number(d.points[m]):Number(d.firstPoint??1)+m-Number(d.min)})}
    return dist;
  }
  function renderModal() {
    const m=state.modal;
    if(!m) return '';
    let inner='';
    if(m.type==='new-session'){
      const d=state.draft, dst=draftDistances();
      inner=`<div class="modal-kicker">NY ØKT</div><h2>Sett opp putterunden</h2><p>Velg regler. Alle avstander gir poeng ved treff i konkurranse.</p><form id="new-session-form"><label class="field-label">ØKTTYPE</label><div class="segmented"><button type="button" data-action="draft-type" data-type="competition" class="${d.type==='competition'?'active':''}">🏆 Konkurranse</button><button type="button" data-action="draft-type" data-type="training" class="${d.type==='training'?'active':''}">◎ Trening</button></div>
      <label class="field-label" for="session-title">NAVN PÅ ØKTA</label><input id="session-title" name="title" maxlength="70" value="${escapeHtml(d.title)}" required />
      <div class="field-grid"><div><label class="field-label" for="min-dist">FRA METER</label><select id="min-dist" data-draft="min">${Array.from({length:11},(_,i)=>i+3).map(n=>`<option value="${n}" ${n===Number(d.min)?'selected':''}>${n} m</option>`).join('')}</select></div><div><label class="field-label" for="max-dist">TIL METER</label><select id="max-dist" data-draft="max">${Array.from({length:13},(_,i)=>i+3).map(n=>`<option value="${n}" ${n===Number(d.max)?'selected':''}>${n} m</option>`).join('')}</select></div></div>
      <label class="field-label" for="attempts">PUTTER PER AVSTAND</label><select id="attempts" data-draft="attempts">${[3,5,10,15,20,30].map(n=>`<option value="${n}" ${n===Number(d.attempts)?'selected':''}>${n} putter</option>`).join('')}</select>
      <div class="setup-score-header"><strong>Poeng per treff</strong><span>Kan endres</span></div><div class="points-grid">${dst.map(x=>`<label class="points-edit"><span>${x.meters} m</span><input inputmode="numeric" type="number" min="0" max="100" data-point="${x.meters}" value="${x.points}" /></label>`).join('')}</div>
      <div class="modal-note">Totalt ${dst.length * d.attempts} putter per spiller · Maks ${dst.reduce((a,x)=>a+x.points*d.attempts,0)} poeng.</div><button class="btn primary full" type="submit">Start økta →</button></form>`;
    } else if(m.type==='add-player'||m.type==='join'){
      inner=`<div class="modal-kicker">${m.type==='join'?'VELKOMMEN TIL FELLESROMMET':'NY SPILLER'}</div><h2>${m.type==='join'?'Hva heter du?':'Legg til en spiller'}</h2><p>${m.type==='join'?'Skriv navnet som skal vises på resultatlista.':'Bruk fornavn eller kallenavn. Du kan bytte senere.'}</p><form id="player-form"><label class="field-label" for="player-name">NAVN</label><input id="player-name" name="name" maxlength="28" placeholder="F.eks. Tom André" autofocus required autocomplete="nickname" /><button class="btn primary full" type="submit">${m.type==='join'?'Bli med i rommet':'Legg til spiller'} →</button></form>`;
    } else if(m.type==='profile') {
      inner=`<div class="modal-kicker">MIN PROFIL</div><h2>Hva skal vi kalle deg?</h2><p>Dette navnet vises i konkurransene.</p><form id="profile-form"><label class="field-label">VISNINGSNAVN</label><input name="name" maxlength="28" required autocomplete="nickname"/><button class="btn primary full" type="submit">Lagre profil →</button></form>`;
    } else if(m.type==='edit-name') {
      inner=`<div class="modal-kicker">PROFIL</div><h2>Endre navn</h2><form id="rename-form"><label class="field-label" for="rename-name">VISNINGSNAVN</label><input id="rename-name" name="name" maxlength="28" required value="${escapeHtml(currentPlayer()?.name||'')}" /><button class="btn primary full" type="submit">Lagre →</button></form>`;
    } else if(m.type==='switch-player'){
      inner=`<div class="modal-kicker">SPILLER</div><h2>Hvem skal putte?</h2><div class="switch-list">${players().map(p=>`<button class="switch-member" data-action="select-player" data-id="${escapeHtml(p.id)}">${avatar(p,true)}<strong>${escapeHtml(p.name)}</strong>${p.id===state.me?'<span>✓</span>':'<span>→</span>'}</button>`).join('')}</div>${button('add-player','+ Legg til ny spiller','secondary')}`;
    } else if(m.type==='join-room') {
      inner=`<div class="modal-kicker">FELLESROM</div><h2>Bli med i konkurransen</h2><p>Skriv inn romkoden du fikk av den som arrangerer økta.</p><form id="join-form"><label class="field-label" for="join-code">ROMKODE (10 TEGN)</label><input id="join-code" name="code" maxlength="10" minlength="10" autocapitalize="characters" class="upper" placeholder="ABCDEFGHIJ" required /><button class="btn primary full" type="submit">Bli med →</button></form>`;
    } else if(m.type==='confirm-finish') {
      inner=`<div class="modal-kicker">AVSLUTT ØKT</div><h2>Avslutte denne runden?</h2><p>Resultatene blir lagret i historikken. Dere kan ikke registrere flere putter på denne økta etterpå.</p><div class="modal-buttons">${button('close-modal','Avbryt','outline')}${button('confirm-finish','Avslutt økta','primary')}</div>`;
    } else if(m.type==='leave-room'){
      inner=`<div class="modal-kicker">BYTT MODUS</div><h2>Forlate fellesrommet?</h2><p>Rommet og resultatene blir liggende på nett. Du går tilbake til din personlige treningshistorikk.</p><div class="modal-buttons">${button('close-modal','Avbryt','outline')}${button('confirm-leave','Forlat rommet','primary')}</div>`;
    } else if(m.type==='admin-delete' && isAdmin()){
      inner=`<div class="modal-kicker">ADMINISTRATOR · SLETTING</div><h2>Slette permanent?</h2><p>Du er i ferd med å slette <strong>${escapeHtml(m.title)}</strong>. ${m.kind==='hall'?'Alle resultater i hallkonkurransen og arkivkopiene til deltakerne vil bli slettet.':'Denne spillerøkten blir fjernet fra den personlige historikken.'} Handlingen kan ikke angres.</p><div class="modal-buttons">${button('close-modal','Avbryt','outline')}${button('admin-delete-now','Ja, slett permanent','danger')}</div>`;
    } else if(m.type==='admin-rename' && isAdmin()){
      inner=`<div class="modal-kicker">ADMINISTRATOR</div><h2>Gi konkurransen nytt navn</h2><form id="admin-rename-form"><label class="field-label">NYTT NAVN</label><input name="title" maxlength="70" value="${escapeHtml(m.title)}" required><button type="submit" class="btn primary full">Lagre navn</button></form>`;
    } else if(m.type==='share'){
      const link=inviteLink();
      inner=`<div class="modal-kicker">INVITER GJENGEN</div><h2>Del rommet</h2><p>Alle åpner samme adresse og logger inn på sin egen konto. Resultatene kommer live.</p><div class="share-code">${escapeHtml(state.roomId)}</div><div class="copy-link">${escapeHtml(link)}</div><div class="modal-buttons">${button('copy-code','Kopier kode','outline')}${button('copy-invite','Kopier lenke','primary')}</div>`;
    }
    return `<div class="modal-backdrop" role="presentation"><div class="modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(m.type)}"><button class="modal-close" data-action="close-modal" aria-label="Lukk">×</button>${inner}</div></div>`;
  }
  function render() {
    if(!el)return;
    if(cloudAvailable() && !state.authReady){el.innerHTML='<div class="boot"><div class="logo-mark">◎</div><h1>PuttLiga</h1><p>Kobler til Firebase …</p></div>';return;}
    if(cloudAvailable() && !state.account){el.innerHTML=renderAuthPage();return;}
    const content=({home:renderHome,putt:renderPutt,ranking:renderBoard,progress:renderProgress,more:renderMore,admin:renderAdmin})[state.tab]?.() || renderHome();
    el.innerHTML=`${renderHeader()}<main class="main">${content}</main>${nav()}${renderModal()}${state.toast?`<div class="toast ${state.toast.error?'error':''}" role="status">${state.toast.error?'!':'✓'} ${escapeHtml(state.toast.text)}</div>`:''}${state.busy?'<div class="busy-cover"><div class="spinner"></div></div>':''}`;
  }
  function setTab(tab) {if(tab==='admin'&&!isAdmin())return toast('Kun verifisert administrator har tilgang.',true);state.tab=tab;state.modal=null;window.scrollTo({top:0,behavior:'instant'});render();}
  function openNewSession(){if(!isHost())return toast('Bare den som opprettet rommet kan starte en økt.',true);if(currentSession())return toast('Avslutt aktiv økt før du starter en ny.',true);state.draft=newDraft();state.modal={type:'new-session'};render()}
  function addPlayerModal() {state.modal={type:state.mode==='cloud'?'join':'add-player'};render()}
  function scoreKey(sid,pid) {return `${sid}::${pid}`}
  async function recordShot(hit,undo=false) {
    const s=currentSession(),p=currentPlayer();if(!s||!p)return toast('Velg en spiller først.',true);
    const d=s.distances.find(x=>x.meters===state.selectedDistance)||s.distances[0];
    const key=scoreKey(s.id,p.id),dk=String(d.meters);
    try {
      if(state.mode==='cloud') {
        const ref=firebase.doc(db,'rooms',state.roomId,'sessions',s.id,'scores',state.account.uid);
        const archiveId=`room-${state.roomId}-${s.id}`;
        const archiveRef=firebase.doc(db,'users',state.account.uid,'sessions',archiveId);
        await firebase.runTransaction(db,async tx=>{
          const snap=await tx.get(ref),shots={...(snap.exists()?snap.data().shots:{})},arr=[...(shots[dk]||[])];
          if(undo){if(!arr.length)throw Error('Ingen putter å angre.');arr.pop()}
          else{if(arr.length>=s.attempts)throw Error('Alle putter på avstanden er registrert.');arr.push(hit)}
          shots[dk]=arr;
          // Same transaction: competition score and personal history are saved together.
          tx.set(ref,{shots,updatedAt:now()});
          tx.set(archiveRef,{...s,id:archiveId,createdBy:state.account.uid,shots,status:'done',sourceRoom:state.roomId,sourceSession:s.id,updatedAt:now()});
        });
      } else if(state.mode==='personal') {
        const ref=firebase.doc(db,'users',state.account.uid,'sessions',s.id);
        await firebase.runTransaction(db,async tx=>{
          const snap=await tx.get(ref);if(!snap.exists()||snap.data().status!=='active')throw Error('Økta er avsluttet.');
          const shots={...(snap.data().shots||{})},arr=[...(shots[dk]||[])];
          if(undo){if(!arr.length)throw Error('Ingen putter å angre.');arr.pop()}
          else{if(arr.length>=s.attempts)throw Error('Alle putter på avstanden er registrert.');arr.push(hit)}
          shots[dk]=arr;tx.update(ref,{shots,updatedAt:now()});
        });
      } else {
        const entry=state.scores[key]||{shots:{},updatedAt:now()};
        const arr=[...(entry.shots[dk]||[])];
        if(undo){if(!arr.length)return;arr.pop()}else{if(arr.length>=s.attempts)return;arr.push(hit)}
        entry.shots={...entry.shots,[dk]:arr};entry.updatedAt=now();state.scores[key]=entry;persistLocal();render();
      }
      if(!undo && navigator.vibrate)navigator.vibrate(10);
    } catch(e){toast(friendlyError(e),true)}
  }
  async function createSession(form) {
    const d=state.draft;if(!d)return;
    const title=(form.querySelector('[name="title"]')?.value||'Putteøkt').trim().slice(0,70);
    const distances=draftDistances(),attempts=Number(d.attempts);
    if(!title||!distances.length||distances.length>15||attempts<1||attempts>30) return toast('Kontroller oppsettet.',true);
    const s={title,type:d.type,distances,attempts,createdAt:now(),createdBy:state.mode==='local'?state.me:state.account.uid,status:'active',endedAt:null};
    state.busy=true;render();
    try {
      if(state.mode==='cloud'){
        const ref=firebase.doc(firebase.collection(db,'rooms',state.roomId,'sessions'));
        const batch=firebase.writeBatch(db);batch.set(ref,s);batch.update(firebase.doc(db,'rooms',state.roomId),{activeSessionId:ref.id});await batch.commit();state.selectedDistance=distances[0].meters;
      }else if(state.mode==='personal'){
        const id=uid();await firebase.setDoc(firebase.doc(db,'users',state.account.uid,'sessions',id),{...s,id,shots:{},sourceRoom:null,sourceSession:null,updatedAt:now()});
        if(!state.sessions.some(existing=>existing.id===id))state.sessions.unshift({...s,id});state.scores[scoreKey(id,state.account.uid)]={shots:{}};state.activeSessionId=id;state.selectedDistance=distances[0].meters;
      }else{s.id=uid();state.sessions.push(s);state.activeSessionId=s.id;state.selectedDistance=distances[0].meters;persistLocal()}
      state.modal=null;state.inspectId=null;state.tab='putt';toast('Økta er startet!');
    }catch(e){toast('Kunne ikke starte økta: '+friendlyError(e),true)}finally{state.busy=false;render()}
  }
  async function addPlayer(form){
    const name=(form.querySelector('[name="name"]')?.value||'').trim().replace(/\s+/g,' ').slice(0,28);
    if(!name)return toast('Skriv inn et navn.',true);
    if(state.account){await saveProfile(name);state.modal=null;return}
    const p={id:uid(),name,createdAt:now()};state.players.push(p);state.me=p.id;persistLocal();state.modal=null;toast('Velkommen, '+name+'!');
  }
  async function renamePlayer(form) {
    const name=(form.querySelector('[name="name"]')?.value||'').trim().replace(/\s+/g,' ').slice(0,28);
    if(!name)return toast('Skriv inn et navn.',true);
    try {if(state.account){await saveProfile(name)}
      else{const p=currentPlayer();if(p)p.name=name;persistLocal()}
      state.modal=null;toast('Navnet er oppdatert.');
    }catch(e){toast('Kunne ikke lagre navn: '+friendlyError(e),true)}
  }
  async function finishSession() {
    const s=currentSession();if(!s||!isHost())return;
    state.busy=true;render();
    try {if(state.mode==='cloud'){
      const batch=firebase.writeBatch(db);batch.update(firebase.doc(db,'rooms',state.roomId,'sessions',s.id),{status:'done',endedAt:now()});batch.update(firebase.doc(db,'rooms',state.roomId),{activeSessionId:null});await batch.commit();
    }else if(state.mode==='personal'){
      await firebase.updateDoc(firebase.doc(db,'users',state.account.uid,'sessions',s.id),{status:'done',endedAt:now(),updatedAt:now()});state.activeSessionId=null;
    }else{s.status='done';s.endedAt=now();state.activeSessionId=null;persistLocal()}
      state.modal=null;state.inspectId=s.id;state.tab='ranking';toast('Økta er avsluttet og lagret.');
    }catch(e){toast('Kunne ikke avslutte økta: '+friendlyError(e),true)}finally{state.busy=false;render()}
  }
  function download(name,content,mime='text/plain;charset=utf-8') {
    const blob=new Blob([content],{type:mime}),url=URL.createObjectURL(blob),a=document.createElement('a');
    a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
  }
  function exportCSV(){
    const rows=[['Dato','Økt','Type','Spiller','Avstand (m)','Putt nr','Treff (1/0)','Poeng']];
    const ownHistory=!!state.account;
    const list=ownHistory?historySessions():sessions();
    const people=ownHistory?[{id:state.account.uid,name:state.profile?.name||'Meg'}]:players();
    for(const s of list)for(const p of people)for(const d of s.distances){const shots=shotsFor(s.id,p.id)[String(d.meters)]||[];shots.forEach((hit,i)=>rows.push([dateTime(s.createdAt),s.title,s.type==='competition'?'Konkurranse':'Trening',p.name,d.meters,i+1,hit,hit*d.points]))}
    const csv='\ufeff'+rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(';')).join('\r\n');
    download(`puttliga-resultater-${new Date().toISOString().slice(0,10)}.csv`,csv,'text/csv;charset=utf-8');toast('CSV-fil med alle putter er lastet ned.');
  }
  function exportJSON(){download(`puttliga-sikkerhetskopi-${new Date().toISOString().slice(0,10)}.json`,JSON.stringify({app:'puttliga',version:1,exportedAt:now(),data:local},null,2),'application/json');toast('Sikkerhetskopien er lastet ned.')}
  function importJSON(){const input=document.createElement('input');input.type='file';input.accept='.json,application/json';input.onchange=async()=>{
    try{const data=JSON.parse(await input.files[0].text());if(data.app!=='puttliga'||!data.data||!Array.isArray(data.data.players)||!Array.isArray(data.data.sessions)||typeof data.data.scores!=='object')throw Error('Ugyldig PuttLiga-fil.');
      if(!confirm('Dette erstatter alle LOKALE resultater på denne enheten. Fortsette?'))return;
      local={...DEFAULT_LOCAL(),...data.data};state.players=local.players;state.sessions=local.sessions;state.scores=local.scores;state.me=local.me;state.activeSessionId=local.activeSessionId;persistLocal();toast('Sikkerhetskopien er gjenopprettet.');
    }catch(e){toast('Import feilet: '+e.message,true)}
  };input.click()}
  function inviteLink() {const u=new URL(location.href);u.searchParams.set('rom',state.roomId);u.hash='';return u.href}
  function copy(text) {return navigator.clipboard?.writeText(text).then(()=>toast('Kopiert!')).catch(()=>fallbackCopy(text))||fallbackCopy(text)}
  function fallbackCopy(text){const input=document.createElement('textarea');input.value=text;document.body.appendChild(input);input.select();try{document.execCommand('copy');toast('Kopiert!')}catch{toast('Kunne ikke kopiere. Marker teksten manuelt.',true)}input.remove()}
  function clearSubs(){unsubs.forEach(f=>f());unsubs=[];scoreUnsubs.forEach(f=>f());scoreUnsubs.clear()}
  function localMode() {
    // Personal training is the default authenticated mode; guest local mode only without Firebase.
    clearSubs();state.roomId=null;state.room=null;state.inspectId=null;
    try {localStorage.removeItem(ROOM_KEY)} catch {}
    const u=new URL(location.href);u.searchParams.delete('rom');history.replaceState(null,'',u.pathname+u.search+u.hash);state.modal=null;state.tab='home';
    if(state.account){state.mode='personal';applyPersonalView()}
    else{state.mode='local';state.players=local.players;state.sessions=local.sessions;state.scores=local.scores;state.me=local.me;state.activeSessionId=local.activeSessionId;render()}
  }
  function applyPersonalView(){
    if(!state.account)return;
    state.mode='personal';state.roomId=null;state.room=null;
    state.me=state.account.uid;
    state.players=[{id:state.account.uid,name:state.profile?.name||'Spiller'}];
    state.sessions=historySessions().filter(s=>!s.sourceRoom);
    state.scores={};for(const s of state.sessions)state.scores[scoreKey(s.id,state.me)]={shots:s.shots||{},updatedAt:s.updatedAt};
    state.activeSessionId=state.sessions.find(s=>s.status==='active')?.id || null;
    render();
  }
  function makeCode(){const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',values=new Uint32Array(10);crypto.getRandomValues(values);return [...values].map(v=>chars[v%chars.length]).join('')}
  async function createRoom(){
    if(!cloudAvailable())return toast('Firebase må aktiveres først.',true);
    if(!state.cloudReady)return toast('Nettjenesten er ikke klar. Prøv igjen.',true);
    state.busy=true;render();
    try {const code=makeCode(),ref=firebase.doc(db,'rooms',code);await firebase.setDoc(ref,{title:'PuttLiga-hallen',ownerUid:auth.currentUser.uid,createdAt:now(),activeSessionId:null,v:1});await joinRoom(code);toast('Fellesrom opprettet! Del lenken med gjengen.');}
    catch(e){toast('Kunne ikke opprette rom: '+e.message,true)}finally{state.busy=false;render()}
  }
  async function joinRoom(roomId){
    const code=String(roomId||'').trim().toUpperCase();if(!/^[A-HJ-NP-Z2-9]{10}$/.test(code))throw Error('Romkoden må være 10 tegn.');
    if(!state.cloudReady||!state.account)throw Error('Logg inn først.');
    const ref=firebase.doc(db,'rooms',code),roomSnap=await firebase.getDoc(ref);
    if(!roomSnap.exists())throw Error('Fant ikke fellesrommet. Sjekk romkoden.');
    // Membership is attached to the stable email/password account.
    const meRef=firebase.doc(db,'rooms',code,'players',state.account.uid);
    const meSnap=await firebase.getDoc(meRef);
    if(!meSnap.exists())await firebase.setDoc(meRef,{name:state.profile?.name||'Spiller',uid:state.account.uid,color:colorIndex(state.account.uid),createdAt:now()});
    clearSubs();state.roomId=code;state.mode='cloud';state.room={...roomSnap.data()};state.players=[];state.sessions=[];state.scores={};state.activeSessionId=roomSnap.data().activeSessionId||null;state.inspectId=null;state.me=state.account.uid;
    localStorage.setItem(ROOM_KEY,code);
    const u=new URL(location.href);u.searchParams.set('rom',code);history.replaceState(null,'',u.pathname+u.search+u.hash);
    unsubs.push(firebase.onSnapshot(ref,snap=>{if(snap.exists()){state.room=snap.data();state.activeSessionId=snap.data().activeSessionId;render()}},onCloudError));
    unsubs.push(firebase.onSnapshot(firebase.collection(db,'rooms',code,'players'),snap=>{state.players=snap.docs.map(d=>({id:d.id,...d.data()}));render()},onCloudError));
    unsubs.push(firebase.onSnapshot(firebase.collection(db,'rooms',code,'sessions'),snap=>{
      state.sessions=snap.docs.map(d=>({id:d.id,...d.data()}));
      const ids=new Set(state.sessions.map(s=>s.id));
      for(const [id,unsub] of scoreUnsubs)if(!ids.has(id)){unsub();scoreUnsubs.delete(id)}
      for(const ss of state.sessions)if(!scoreUnsubs.has(ss.id)){
        const off=firebase.onSnapshot(firebase.collection(db,'rooms',code,'sessions',ss.id,'scores'),snapshot=>{
          for(const k of Object.keys(state.scores))if(k.startsWith(ss.id+'::'))delete state.scores[k];
          snapshot.docs.forEach(d=>state.scores[scoreKey(ss.id,d.id)]={shots:d.data().shots||{},updatedAt:d.data().updatedAt});render();
        },onCloudError);scoreUnsubs.set(ss.id,off);
      }
      render();
    },onCloudError));
    state.modal=null;state.tab='home';render();
  }
  function onCloudError(error){state.cloudError=error.message||String(error);toast('Nettfeil: '+state.cloudError,true)}
  function friendlyError(e){
    const code=e?.code || '';
    return ({'auth/email-already-in-use':'E-postadressen er allerede registrert.','auth/invalid-email':'Ugyldig e-postadresse.',
      'auth/weak-password':'Passordet er for svakt. Bruk minst seks tegn.', 'auth/invalid-credential':'Feil e-post eller passord.',
      'auth/wrong-password':'Feil e-post eller passord.','auth/too-many-requests':'For mange forsøk. Prøv igjen senere.',
      'permission-denied':'Ingen tilgang til databasen. Sjekk Firestore-reglene.', 'auth/network-request-failed':'Ingen nettforbindelse.'})[code] || e?.message || 'Noe gikk galt.';
  }
  async function saveProfile(name){
    const id=state.account.uid,nameClean=String(name).trim().replace(/\s+/g,' ').slice(0,28);
    if(!nameClean)throw Error('Navn mangler.');
    const profile={name:nameClean,createdAt:state.profile?.createdAt||now()};
    await firebase.setDoc(firebase.doc(db,'users',id),profile);
    state.profile=profile;
    if(state.mode==='cloud')await firebase.updateDoc(firebase.doc(db,'rooms',state.roomId,'players',id),{name:nameClean});
    if(state.mode==='personal')applyPersonalView();
  }
  async function loadAdminData(){
    if(!isAdmin()||!db)return;
    state.adminLoading=true;render();
    try{
      const [roomsSnapshot, usersSnapshot]=await Promise.all([
        firebase.getDocs(firebase.collection(db,'rooms')),
        firebase.getDocs(firebase.collection(db,'users'))
      ]);
      const rooms=roomsSnapshot.docs.map(doc=>({id:doc.id,...doc.data()}));
      const users=usersSnapshot.docs.map(doc=>({uid:doc.id,...doc.data()}));
      // The app is for a small putting group. Avoid firing unbounded simultaneous reads.
      const hallSessions=[];
      for(const room of rooms){
        const snap=await firebase.getDocs(firebase.collection(db,'rooms',room.id,'sessions'));
        snap.docs.forEach(doc=>hallSessions.push({id:doc.id,roomId:room.id,...doc.data()}));
      }
      const personalSessions=[];
      for(const user of users){
        const snap=await firebase.getDocs(firebase.collection(db,'users',user.uid,'sessions'));
        snap.docs.forEach(doc=>personalSessions.push({id:doc.id,ownerUid:user.uid,playerName:user.name||'Spiller',...doc.data()}));
      }
      if(!isAdmin())return;
      state.adminData={rooms,users,hallSessions,personalSessions};state.adminLoaded=true;
    }catch(err){toast('Kunne ikke hente adminoversikt: '+friendlyError(err),true)}
    finally{state.adminLoading=false;render()}
  }
  async function saveAdminDefaults(form){
    if(!isAdmin())throw Error('Kun administrator kan endre standardoppsettet.');
    const d=Object.fromEntries(['min','max','attempts','firstPoint'].map(key=>[key,Number(form.elements.namedItem(key)?.value)]));
    if(!Object.values(d).every(Number.isInteger)||d.min<3||d.min>13||d.max<3||d.max>15||d.max<d.min||d.max-d.min>12||![3,5,10,15,20,30].includes(d.attempts)||d.firstPoint<0||d.firstPoint+d.max-d.min>100)throw Error('Sjekk avstander og poengverdier.');
    await firebase.setDoc(adminSettingRef(),{...d,updatedAt:now()});
    state.competitionDefaults=d;toast('Standardoppsettet er oppdatert.');
  }
  async function deleteAdminItem(){
    if(!isAdmin()||state.modal?.type!=='admin-delete')throw Error('Ingen administratortilgang.');
    const item={...state.modal};state.busy=true;render();
    try{
      if(item.kind==='personal'){
        await firebase.deleteDoc(firebase.doc(db,'users',item.owner,'sessions',item.id));
      }else{
        const roomRef=firebase.doc(db,'rooms',item.room),sessionRef=firebase.doc(db,'rooms',item.room,'sessions',item.id);
        const [roomSnap,scoreSnap]=await Promise.all([
          firebase.getDoc(roomRef),firebase.getDocs(firebase.collection(db,'rooms',item.room,'sessions',item.id,'scores'))
        ]);
        if(scoreSnap.size>220)throw Error('For mange deltakere til trygg sletting her. Kontakt administrator.');
        const batch=firebase.writeBatch(db);
        for(const score of scoreSnap.docs){
          batch.delete(firebase.doc(db,'users',score.id,'sessions',`room-${item.room}-${item.id}`));
          batch.delete(score.ref);
        }
        batch.delete(sessionRef);
        if(roomSnap.exists()&&roomSnap.data().activeSessionId===item.id)batch.update(roomRef,{activeSessionId:null});
        await batch.commit();
      }
      state.modal=null;await loadAdminData();toast('Økten er slettet.');
    }catch(err){toast('Kunne ikke slette: '+friendlyError(err),true)}
    finally{state.busy=false;render()}
  }
  async function renameAdminSession(form){
    if(!isAdmin()||state.modal?.type!=='admin-rename')throw Error('Ingen administratortilgang.');
    const title=form.elements.namedItem('title').value.trim().slice(0,70),m={...state.modal};
    if(!title)throw Error('Navnet kan ikke være tomt.');
    await firebase.updateDoc(firebase.doc(db,'rooms',m.room,'sessions',m.id),{title});
    state.modal=null;await loadAdminData();toast('Navnet er endret.');
  }
  async function refreshAdminVerification(){
    if(!auth?.currentUser||!adminEmailAccount())return;
    await firebase.reload(auth.currentUser);
    await firebase.getIdToken(auth.currentUser,true);
    state.account=auth.currentUser;
    if(isAdmin())toast('E-post bekreftet! Administratortilgang er aktivert.');
    else toast('E-posten er ikke bekreftet ennå. Åpne lenken i e-posten først.',true);
  }
  function subscribeCompetitionDefaults(){
    if(settingsUnsub){settingsUnsub();settingsUnsub=null;}
    if(!state.account||!db)return;
    settingsUnsub=firebase.onSnapshot(adminSettingRef(),snap=>{
      const data=snap.exists()?snap.data():{};
      state.competitionDefaults={...COMPETITION_DEFAULTS,...Object.fromEntries(['min','max','attempts','firstPoint'].filter(k=>Number.isInteger(data[k])).map(k=>[k,data[k]]))};
      if(state.tab==='admin')render();
    },onCloudError);
  }
  async function submitAuth(form){
    const email=form.querySelector('[name="email"]').value.trim(),password=form.querySelector('[name="password"]')?.value;
    state.busy=true;render();
    try{
      if(state.authTab==='reset'){await firebase.sendPasswordResetEmail(auth,email);toast('Hvis kontoen finnes, blir e-post med lenke sendt.');state.authTab='login'}
      else if(state.authTab==='register'){
        state.pendingSignupName=(form.querySelector('[name="name"]')?.value||'').trim().replace(/\s+/g,' ').slice(0,28);
        if(!state.pendingSignupName)throw Error('Skriv inn visningsnavnet ditt.');
        const credential=await firebase.createUserWithEmailAndPassword(auth,email,password);
        if(email.toLowerCase()===ADMIN_EMAIL)await firebase.sendEmailVerification(credential.user);
      }else await firebase.signInWithEmailAndPassword(auth,email,password);
    }catch(e){toast(friendlyError(e),true)}finally{state.busy=false;render()}
  }
  function subscribePersonal(){
    personalUnsubs.forEach(f=>f());personalUnsubs=[];
    if(!state.account)return;
    const ref=firebase.collection(db,'users',state.account.uid,'sessions');
    personalUnsubs.push(firebase.onSnapshot(ref,snapshot=>{
      state.personalSessions=snapshot.docs.map(d=>({id:d.id,...d.data()}));
      state.personalScores={};
      for(const s of state.personalSessions)state.personalScores[scoreKey(s.id,state.account.uid)]={shots:s.shots||{},updatedAt:s.updatedAt};
      if(state.mode==='personal')applyPersonalView();else render();
    },onCloudError));
  }
  async function initCloud(){
    if(!cloudAvailable()){state.authReady=true;render();return;}
    try{
      const [appModule,authModule,dbModule]=await Promise.all([
        import(`https://www.gstatic.com/firebasejs/${SDK}/firebase-app.js`),
        import(`https://www.gstatic.com/firebasejs/${SDK}/firebase-auth.js`),
        import(`https://www.gstatic.com/firebasejs/${SDK}/firebase-firestore.js`)
      ]);
      firebase={...dbModule,...authModule};app=appModule.initializeApp(window.PUTT_FIREBASE_CONFIG);auth=authModule.getAuth(app);db=dbModule.getFirestore(app);
      authModule.onAuthStateChanged(auth,async user=>{
        if(!user){clearSubs();personalUnsubs.forEach(f=>f());personalUnsubs=[];if(settingsUnsub){settingsUnsub();settingsUnsub=null;}state.account=null;state.profile=null;state.authReady=true;state.cloudReady=true;state.mode='local';state.personalSessions=[];state.personalScores={};state.adminData={rooms:[],hallSessions:[],users:[],personalSessions:[]};state.adminLoaded=false;render();return}
        state.account=user;state.cloudReady=true;state.authReady=true;state.net='online';
        try {
          const ref=firebase.doc(db,'users',user.uid),snap=await firebase.getDoc(ref);
          state.profile=snap.exists()?snap.data():null;
          if(!state.profile){
            const chosen=state.pendingSignupName || user.email?.split('@')[0]?.slice(0,28) || 'Spiller';
            await saveProfile(chosen);
          }
          state.pendingSignupName='';subscribePersonal();subscribeCompetitionDefaults();
          const code=state.pendingRoom||new URL(location.href).searchParams.get('rom')||localStorage.getItem(ROOM_KEY);
          state.pendingRoom=null;
          if(code){try {await joinRoom(code)}catch(e){localMode();toast('Kunne ikke åpne rom: '+friendlyError(e),true)}}
          else {state.tab='home';applyPersonalView()}
        }catch(e){state.cloudError=friendlyError(e);toast('Kunne ikke åpne profilen: '+friendlyError(e),true)}
        render();
      });
    }catch(e){state.cloudError=friendlyError(e);state.authReady=true;state.net='error';toast('Firebase kunne ikke lastes: '+friendlyError(e),true)}
  }
  document.addEventListener('click',async e=>{
    if(e.target.classList?.contains('modal-backdrop')){state.modal=null;render();return}
    const b=e.target.closest('[data-action]');if(!b||b.disabled)return;
    const action=b.dataset.action;
    try {switch(action){
      case 'open-admin':if(!isAdmin())throw Error('Bekreft administratorens e-post først.');setTab('admin');await loadAdminData();break;
      case 'admin-refresh':if(isAdmin())await loadAdminData();break;
      case 'send-admin-verify':if(!adminEmailAccount())throw Error('Ikke administratorkonto.');await firebase.sendEmailVerification(auth.currentUser);toast('Bekreftelseslenke er sendt til e-posten din.');break;
      case 'refresh-admin-verify':await refreshAdminVerification();break;
      case 'admin-confirm-delete':{
        if(!isAdmin())throw Error('Ingen administratortilgang.');
        const kind=b.dataset.kind,id=b.dataset.id,room=b.dataset.room,owner=b.dataset.owner;
        const record=kind==='hall'?state.adminData.hallSessions.find(x=>x.id===id&&x.roomId===room):state.adminData.personalSessions.find(x=>x.id===id&&x.ownerUid===owner);
        if(!record)throw Error('Økten finnes ikke i administratoroversikten. Oppdater listen.');
        state.modal={type:'admin-delete',kind,id,room,owner,title:record.title};render();break;
      }
      case 'admin-delete-now':await deleteAdminItem();break;
      case 'admin-rename':{
        if(!isAdmin())throw Error('Ingen administratortilgang.');
        const record=state.adminData.hallSessions.find(x=>x.id===b.dataset.id&&x.roomId===b.dataset.room);
        if(!record)throw Error('Konkurransen finnes ikke. Oppdater listen.');
        state.modal={type:'admin-rename',id:record.id,room:record.roomId,title:record.title};render();break;
      }
      case 'stats-filter':state.statsFilter=b.dataset.filter;state.statsDistance=null;render();break;
      case 'stats-distance':state.statsDistance=Number(b.dataset.distance);render();break;
      case 'tab':if(b.dataset.tab==='ranking'&&state.tab==='putt'&&currentSession())state.inspectId=currentSession().id;setTab(b.dataset.tab);break;
      case 'new-session':openNewSession();break;
      case 'open-active':state.tab='putt';state.selectedDistance=currentSession()?.distances[0]?.meters;render();break;
      case 'inspect':state.inspectId=b.dataset.id;state.tab='ranking';render();break;
      case 'distance':state.selectedDistance=Number(b.dataset.distance);render();break;
      case 'shot':await recordShot(Number(b.dataset.hit));break;
      case 'undo':await recordShot(0,true);break;
      case 'add-player':addPlayerModal();break;
      case 'switch-player':state.modal={type:'switch-player'};render();break;
      case 'select-player':state.me=b.dataset.id;state.modal=null;persistLocal();render();break;
      case 'edit-name':state.modal={type:'edit-name'};render();break;
      case 'draft-type':state.draft.type=b.dataset.type;state.draft.title=state.draft.type==='competition'?`Hallkonkurranse ${new Intl.DateTimeFormat('nb-NO',{day:'numeric',month:'short'}).format(new Date())}`:`Puttetrening ${new Intl.DateTimeFormat('nb-NO',{day:'numeric',month:'short'}).format(new Date())}`;render();break;
      case 'close-modal':state.modal=null;render();break;
      case 'finish-session':state.modal={type:'confirm-finish'};render();break;
      case 'confirm-finish':await finishSession();break;
      case 'create-room':await createRoom();break;
      case 'join-room-modal':state.modal={type:'join-room'};render();break;
      case 'leave-room':state.modal={type:'leave-room'};render();break;
      case 'confirm-leave':localMode();break;
      case 'auth-login':state.authTab='login';render();break;
      case 'auth-register':state.authTab='register';render();break;
      case 'auth-reset':state.authTab='reset';render();break;
      case 'login':state.account=null;state.authReady=true;state.authTab='login';render();break;
      case 'sign-out':await firebase.signOut(auth);localMode();state.authTab='login';break;
      case 'share':state.modal={type:'share'};render();break;
      case 'copy-code':copy(state.roomId);break;
      case 'copy-invite':copy(inviteLink());break;
      case 'export-csv':exportCSV();break;
      case 'export-json':exportJSON();break;
      case 'import-json':importJSON();break;
    }}catch(err){toast(err.message||'Noe gikk galt.',true)}
  });
  // Tastatursnarvei: Lukk popup med Escape.
  document.addEventListener('keydown', e=>{if(e.key==='Escape' && state.modal){state.modal=null;render();}});
  document.addEventListener('change',e=>{
    const b=e.target;
    if(b.dataset.draft && state.draft){
      const val=Number(b.value),name=b.dataset.draft;state.draft[name]=val;
      if(state.draft.min>state.draft.max){if(name==='min')state.draft.max=val;else state.draft.min=val}
      if(state.draft.max-state.draft.min>12){if(name==='min')state.draft.max=val+12;else state.draft.min=val-12}
      render();
    }
    if(b.dataset.point && state.draft){state.draft.points[b.dataset.point]=clamp(b.value,0,100);const node=document.querySelector('.modal-note');if(node){const ds=draftDistances();node.textContent=`Totalt ${ds.length * state.draft.attempts} putter per spiller · Maks ${ds.reduce((a,x)=>a+x.points*state.draft.attempts,0)} poeng.`}}
  });
  document.addEventListener('submit',async e=>{
    const form=e.target;if(!['new-session-form','player-form','rename-form','join-form','auth-form','profile-form','admin-defaults-form','admin-rename-form'].includes(form.id))return;e.preventDefault();
    try{
      if(form.id==='admin-defaults-form')await saveAdminDefaults(form);
      else if(form.id==='admin-rename-form')await renameAdminSession(form);
      else if(form.id==='auth-form')await submitAuth(form);
      else if(form.id==='profile-form')await saveProfile(form.querySelector('[name="name"]').value);
      else if(form.id==='new-session-form')await createSession(form);
      else if(form.id==='player-form')await addPlayer(form);
      else if(form.id==='rename-form')await renamePlayer(form);
      else if(form.id==='join-form'){
        state.busy=true;render();await joinRoom(form.querySelector('[name="code"]').value);
        state.busy=false;render();toast('Du er med i fellesrommet!');
      }
    }catch(err){state.busy=false;toast(err.message||'Noe gikk galt.',true)}
  });
  window.addEventListener('online',()=>{state.net='online';render()});
  window.addEventListener('offline',()=>{state.net='offline';render()});
  render();initCloud();
  if(location.protocol==='https:'&&'serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{});
  // Enkel kontroll i nettleserens konsoll ved feilsøking.
  window.PuttLiga={version:'4.0',getState:()=>({mode:state.mode,roomId:state.roomId,players:state.players.length,sessions:state.sessions.length,cloudReady:state.cloudReady})};
})();
