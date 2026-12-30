const STATE_KEY = 'PSC_SMART_CAMP_2027_STATE';
const STATE_COUNT_KEY = STATE_KEY + '_COUNT';
const STATE_CHUNK_SIZE = 8000;

function doGet(e) {
  if (e && e.parameter && e.parameter.action === 'getState') {
    return jsonOutput_(api('getState', {}));
  }
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('PSC Smart Camp 2027 | The Hidden Spy Edition')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    return jsonOutput_(api(body.action, body.payload || {}));
  } catch (error) {
    return jsonOutput_({ ok: false, error: String(error.message || error) });
  }
}

function api(action, payload) {
  payload = payload || {};
  try {
    switch (action) {
      case 'getState':
        return { ok: true, state: visibleState_(loadState_(), payload) };
      case 'authenticate':
        return authenticate_(payload);
      case 'saveState':
        return saveState_(payload);
      case 'saveTeam':
        return saveTeam_(payload);
      case 'recordScan':
        return recordScan_(payload);
      case 'submitPhoto':
      case 'submitShoutout':
        return submitQueueItem_(action, payload);
      case 'submitSOS':
        return submitSos_(payload);
      case 'toggleFreeze':
        return toggleFreeze_(payload);
      default:
        return { ok: false, error: 'Unknown action: ' + action };
    }
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
}

function loadState_() {
  const properties = PropertiesService.getScriptProperties();
  const count = Number(properties.getProperty(STATE_COUNT_KEY)) || 0;
  let raw = '';
  if (count) {
    for (let i = 0; i < count; i++) {
      const part = properties.getProperty(STATE_KEY + '_PART_' + i);
      if (part === null) throw new Error('Stored state is incomplete; restore from backup');
      raw += part;
    }
  } else {
    raw = properties.getProperty(STATE_KEY);
  }
  if (raw) {
    try { return JSON.parse(raw); } catch (e) { /* restore from seed below */ }
  }
  const state = seedState_();
  PropertiesService.getScriptProperties().setProperty(STATE_KEY, JSON.stringify(state));
  return state;
}

function authenticate_(payload) {
  const state = loadState_();
  const pin = String(payload.pin || '');
  if (pin === '9999') return { ok: true, role: 'admin', state: visibleState_(state, { role: 'admin', pin: pin }) };
  if (pin && pin === String(state.settings.staffPin || '1234')) {
    return { ok: true, role: 'staff', state: visibleState_(state, { role: 'staff', pin: pin }) };
  }
  throw new Error('PIN ไม่ถูกต้อง');
}

function visibleState_(state, actor) {
  const view = JSON.parse(JSON.stringify(state));
  actor = actor || {};
  const role = actor.role || 'guest';
  if (role === 'admin' && String(actor.pin) === '9999') return view;
  if (role === 'staff' && String(actor.pin) === String(state.settings.staffPin || '1234')) {
    delete view.settings.staffPin;
    view.teams.forEach(function (team) {
      delete team.spy;
      (team.members || []).forEach(function (member) { delete member.spy; });
    });
    return view;
  }
  delete view.settings.staffPin;
  view.teams.forEach(function (team) {
    delete team.spy;
    if (role !== 'team' || String(actor.teamId) !== String(team.id)) {
      team.members = [];
    } else {
      (team.members || []).forEach(function (member) { delete member.spy; });
    }
  });
  return view;
}

function requireRole_(payload, role) {
  const pin = String(payload.pin || '');
  const actor = String(payload.role || '');
  if (role === 'admin' && actor === 'admin' && pin === '9999') return true;
  if (role === 'staff' && actor === 'admin' && pin === '9999') return true;
  if (role === 'staff' && actor === 'staff' && pin === String(loadState_().settings.staffPin || '1234')) return true;
  throw new Error('ไม่มีสิทธิ์ดำเนินการนี้');
}

function saveState_(payload) {
  requireRole_(payload, 'staff');
  const state = payload.state;
  if (!state || typeof state !== 'object' || !state.teams || !state.stations) {
    throw new Error('Invalid state payload');
  }
  const previous = loadState_();
  state.settings = Object.assign({}, previous.settings || {}, state.settings || {});
  if (payload.role !== 'admin') {
    state.teams.forEach(function (item) {
      const oldTeam = previous.teams.find(function (old) { return old.id === item.id; });
      if (!oldTeam) return;
      item.spy = oldTeam.spy;
      (item.members || []).forEach(function (member) {
        const oldMember = (oldTeam.members || []).find(function (old) { return old.name === member.name; });
        if (oldMember) member.spy = oldMember.spy;
      });
    });
  }
  writeState_(state);
  return { ok: true, state: visibleState_(state, payload) };
}

function writeState_(state) {
  const serialized = JSON.stringify(state);
  if (serialized.length > 450000) throw new Error('State is too large to save');
  const properties = PropertiesService.getScriptProperties();
  const oldCount = Number(properties.getProperty(STATE_COUNT_KEY)) || 0;
  const count = Math.ceil(serialized.length / STATE_CHUNK_SIZE);
  const chunks = {};
  for (let i = 0; i < count; i++) {
    chunks[STATE_KEY + '_PART_' + i] = serialized.slice(i * STATE_CHUNK_SIZE, (i + 1) * STATE_CHUNK_SIZE);
  }
  properties.setProperties(chunks, false);
  properties.setProperty(STATE_COUNT_KEY, String(count));
  for (let i = count; i < oldCount; i++) properties.deleteProperty(STATE_KEY + '_PART_' + i);
  properties.deleteProperty(STATE_KEY);
}

function saveTeam_(payload) {
  if (payload.role !== 'team' || !payload.teamId) throw new Error('ไม่มีสิทธิ์แก้ไขข้อมูลทีม');
  const state = loadState_();
  const existing = state.teams.find(function (item) { return item.id === payload.teamId; });
  const proposed = payload.team || {};
  if (!existing || proposed.id !== existing.id) throw new Error('ไม่พบทีม');
  (existing.members || []).forEach(function (member, index) {
    const updated = (proposed.members || [])[index];
    if (!updated || updated.name !== member.name) return;
    member.suspect = String(updated.suspect || 'ยังไม่แน่ใจ').slice(0, 60);
    member.clue = String(updated.clue || '').slice(0, 500);
  });
  existing.guessLevel = Math.max(Number(existing.guessLevel) || 0, Math.min(3, Number(proposed.guessLevel) || 0));
  existing.guessHistory = existing.guessHistory || [];
  (proposed.guessHistory || []).forEach(function (guess) {
    const duplicate = existing.guessHistory.some(function (item) {
      return item.at === guess.at && item.answer === guess.answer;
    });
    if (!duplicate && (existing.members || []).some(function (member) { return member.name === guess.answer; })) {
      existing.guessHistory.unshift({ answer: guess.answer, at: String(guess.at || new Date().toISOString()) });
    }
  });
  if (proposed.survey !== undefined) existing.survey = String(proposed.survey).slice(0, 2000);
  (existing.buffs || []).forEach(function (buff, index) {
    const updated = (proposed.buffs || [])[index];
    if (updated && updated.type === buff.type && !buff.used) buff.active = Boolean(updated.active);
  });
  writeState_(state);
  return { ok: true, state: visibleState_(state, { role: 'team', teamId: existing.id }) };
}

function recordScan_(payload) {
  requireRole_(payload, 'staff');
  return withStateLock_(function () {
  const state = loadState_();
  if (state.frozen) throw new Error('เกมถูกหยุดชั่วคราว');
  const team = state.teams.find(function (item) { return item.id === payload.teamId; });
  const station = state.stations.find(function (item) { return item.id === payload.stationId; });
  if (!team || !station) throw new Error('ไม่พบทีม / ฐานกิจกรรม');
  team.completions = team.completions || [];
  if (team.completions.indexOf(station.id) !== -1) throw new Error('ทีมนี้ประทับฐานนี้แล้ว');
  team.completions.push(station.id);
  const multiplier = (team.buffs || []).some(function (buff) {
    return buff.type === 'x2 คะแนน' && !buff.used && buff.active;
  }) ? 2 : 1;
  const points = (Number(payload.points) || 100) * multiplier;
  team.score = (Number(team.score) || 0) + points;
  team.buffs = (team.buffs || []).map(function (buff) {
    return buff.type === 'x2 คะแนน' && !buff.used && buff.active ? Object.assign({}, buff, { used: true }) : buff;
  });
  state.scanLog = state.scanLog || [];
  const at = new Date().toISOString();
  (team.members || []).forEach(function (member) {
    member.history = member.history || [];
    member.history.unshift({ type: 'station', stationId: station.id, at: at });
  });
  state.scanLog.unshift({ at: at, teamId: team.id, stationId: station.id, points: points });
  writeState_(state);
  return { ok: true, state: visibleState_(state, { role: 'staff', pin: payload.pin }), points: points };
  });
}

function withStateLock_(callback) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { return callback(); } finally { lock.releaseLock(); }
}

function submitQueueItem_(action, payload) {
  const state = loadState_();
  if (payload.role !== 'team' || !state.teams.some(function (team) { return team.id === payload.teamId; })) {
    throw new Error('ไม่มีสิทธิ์ส่งรายการนี้');
  }
  const key = action === 'submitPhoto' ? 'photoQueue' : 'shoutoutQueue';
  state[key] = state[key] || [];
  state[key].unshift({
    id: Utilities.getUuid(),
    teamId: String(payload.teamId || ''),
    text: String(payload.text || '').slice(0, 1000),
    image: String(payload.image || '').slice(0, 250000),
    status: 'pending',
    at: new Date().toISOString()
  });
  writeState_(state);
  return { ok: true, state: visibleState_(state, { role: 'team', teamId: payload.teamId }) };
}

function submitSos_(payload) {
  const state = loadState_();
  if (payload.role !== 'team' || !state.teams.some(function (team) { return team.id === payload.teamId; })) {
    throw new Error('ไม่มีสิทธิ์ส่ง SOS');
  }
  state.sos = state.sos || [];
  state.sos.unshift({ teamId: payload.teamId, at: new Date().toISOString(), status: 'open' });
  writeState_(state);
  return { ok: true, state: visibleState_(state, { role: 'team', teamId: payload.teamId }) };
}

function toggleFreeze_(payload) {
  requireRole_(payload, 'admin');
  const state = loadState_();
  state.frozen = Boolean(payload.frozen);
  writeState_(state);
  return { ok: true, state: state };
}

function jsonOutput_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

function seedState_() {
  return {
    version: 1,
    frozen: false,
    plan: 'A',
    timer: { running: false, seconds: 900, endAt: null },
    teams: [
      { id: 'FD01', name: 'สายลับสีแดง', emoji: '🦊', score: 0, spy: 'มินตรา ใจดี', completions: [], buffs: [], guessLevel: 0, guessHistory: [], members: [
        { name: 'มินตรา ใจดี', major: 'การบัญชี', meal: false, attendance: false, history: [], allergy: 'ถั่วลิสง', spy: true, suspect: 'ยังไม่แน่ใจ', clue: '' },
        { name: 'ธนกฤต แสงทอง', major: 'เทคโนโลยีธุรกิจดิจิทัล', meal: false, attendance: false, history: [], allergy: '', spy: false, suspect: 'ยังไม่แน่ใจ', clue: '' },
        { name: 'พิมพ์ชนก วัฒนชัย', major: 'การตลาด', meal: false, attendance: false, history: [], allergy: 'กุ้ง', spy: false, suspect: 'ยังไม่แน่ใจ', clue: '' }
      ] },
      { id: 'FD02', name: 'นักสืบจิ๋ว', emoji: '🐼', score: 0, spy: 'ภาคิน รุ่งเรือง', completions: [], buffs: [], guessLevel: 0, guessHistory: [], members: [
        { name: 'ภาคิน รุ่งเรือง', major: 'ช่างไฟฟ้ากำลัง', meal: false, attendance: false, history: [], allergy: '', spy: true, suspect: 'ยังไม่แน่ใจ', clue: '' },
        { name: 'ณัฐธิดา พูลเพิ่ม', major: 'คอมพิวเตอร์ธุรกิจ', meal: false, attendance: false, history: [], allergy: 'นมวัว', spy: false, suspect: 'ยังไม่แน่ใจ', clue: '' },
        { name: 'กิตติพงษ์ มั่นคง', major: 'ช่างยนต์', meal: false, attendance: false, history: [], allergy: '', spy: false, suspect: 'ยังไม่แน่ใจ', clue: '' }
      ] }
    ],
    stations: [
      { id: 'ST01', name: 'รหัสลับสายฟ้า', status: 'ว่าง', outdoor: 'ลานกิจกรรมหน้าอาคาร', indoor: 'ห้องประชุม 1' },
      { id: 'ST02', name: 'เขาวงกตนักสืบ', status: 'กำลังเล่น', outdoor: 'สนามหญ้ากลาง', indoor: 'โรงยิม' },
      { id: 'ST03', name: 'ภารกิจเงียบ', status: 'ว่าง', outdoor: 'สวนปาล์ม', indoor: 'ห้องปฏิบัติการ 2' }
    ],
    photoQueue: [], shoutoutQueue: [], scanLog: [], broadcast: '',
    ticker: 'ยินดีต้อนรับสายลับทุกคน! อย่าลืมสังเกตเบาะแสให้ดี 🕵️',
    hints: ['ผู้ต้องสงสัยชอบอยู่ใกล้ฐานกิจกรรม', 'สายลับมีความสามารถพิเศษในการกลมกลืน', 'ลองสังเกตคำใบ้บนบัตรสมาชิก'],
    timeline: [
      { time: '08:00', title: 'ลงทะเบียนสายลับ', detail: 'รับบัตรประจำตัวและรวมทีม' },
      { time: '09:00', title: 'เปิดปฏิบัติการ', detail: 'ชี้แจงกติกาและเริ่มภารกิจ' },
      { time: '12:00', title: 'พักเติมพลัง', detail: 'รับประทานอาหารกลางวัน' },
      { time: '15:30', title: 'เฉลยคดีและมอบรางวัล', detail: 'รวมคะแนนและประกาศผล' }
    ],
    settings: { surprise: true, mystery: false, staffPin: '1234', college: 'วิทยาลัยอาชีวศึกษา', logos: {} },
    shop: [{ name: 'เบาะแสเล็ก', cost: 50, stock: 5 }, { name: 'ขนมสายลับ', cost: 100, stock: 8 }],
    sos: [], secretMissions: [], awards: []
  };
}

/*
README
1. Put Code.gs and index.html in one Apps Script project (or push this folder to GitHub).
2. With clasp: `clasp login`, `clasp create --type webapp`, `clasp push`.
3. In Apps Script, deploy > New deployment > Web app; execute as yourself and choose the
   audience appropriate for your camp. Copy the deployment URL into Settings > Live Web App URL.
4. For a new project, run the web app once to initialize its script-property state.
*/
