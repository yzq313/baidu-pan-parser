import { Client } from 'ssh2';
const conn = new Client();
conn.on('ready', () => {
  const cmds = [
    'cd /opt/baidu-pan-parser && node -e "',
    "import('./server/db.js').then(m => {",
    '  const accs = m.listAccounts();',
    '  for (const a of accs) {',
    '    const ck = m.getAccountCookie(a.id) || \'\';',
    '    const has = (k) => new RegExp(k + \'=\').test(ck);',
    '    console.log(JSON.stringify({id: a.id, name: a.name, username: a.username, enabled: a.enabled, status: a.status, statusMsg: a.statusMsg, vipType: a.vipType, role: a.role, isDefault: a.isDefault, ua: a.uaType, BDUSS: has(\'BDUSS\'), STOKEN: has(\'STOKEN\'), cookieLen: ck.length}));',
    '  }',
    '  console.log(\'---- recent parse_logs ----\');',
    '  for (const l of m.recentLogs(12)) console.log(JSON.stringify({t: l.created_at, ok: l.ok, errno: l.errno, msg: String(l.message).slice(0,80), acc: l.account_id}));',
    '  })"',
  ].join('\n');
  conn.exec(cmds, (err, stream) => {
    if (err) { console.error(err.message); conn.end(); return; }
    let out = '';
    stream.on('data', d => out += d);
    stream.stderr.on('data', d => out += d);
    stream.on('close', () => { console.log(out); conn.end(); });
  });
});
conn.connect({ host: '154.12.40.155', port: 14199, username: 'root', password: 'epsyDROF3522' });
