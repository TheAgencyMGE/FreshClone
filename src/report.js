'use strict';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function nonce() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

function reportHtml(report, webview) {
  const n = nonce();
  const groups = [
    ['blocker', 'Blockers'],
    ['warning', 'Warnings'],
    ['info', 'Notes'],
    ['pass', 'Ready']
  ];
  const cards = groups.map(([severity, label]) => {
    const rows = report.issues.filter(i => i.severity === severity).map(i => {
      const fixButton = i.fix ? `<button class="fix" data-fix="${escapeHtml(i.id)}">${escapeHtml(i.fix.label || 'Apply fix')}</button>` : '';
      const cmd = i.command ? `<code>${escapeHtml(i.command)}</code>` : '';
      return `<article class="issue ${severity}">
        <div class="issue-top"><div><span class="dot"></span><strong>${escapeHtml(i.title)}</strong></div>${fixButton}</div>
        <p>${escapeHtml(i.detail)}</p>${cmd}
      </article>`;
    }).join('');
    if (!rows) return '';
    return `<section><h2>${label} <span>${report.counts[severity] || 0}</span></h2>${rows}</section>`;
  }).join('');

  const trust = report.trusted ? '' : `<div class="trust">Restricted Mode: file checks are active, but commands, runtimes and port probes are paused until you trust this workspace.</div>`;
  const runButton = report.suggestedCommand && !report.counts.blocker ? `<button id="run" class="primary">Run ${escapeHtml(report.suggestedCommand)}</button>` : '';
  return `<!doctype html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}';">
<style nonce="${n}">
:root{color-scheme:light dark}*{box-sizing:border-box}body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);margin:0;padding:28px 34px 64px}.wrap{max-width:980px;margin:0 auto}.hero{display:grid;grid-template-columns:150px 1fr;gap:28px;align-items:center;padding:24px;border:1px solid var(--vscode-panel-border);background:var(--vscode-sideBar-background);border-radius:12px}.score{width:130px;height:130px;border-radius:50%;display:grid;place-items:center;border:10px solid var(--vscode-progressBar-background);font-size:34px;font-weight:800}.eyebrow{opacity:.72;text-transform:uppercase;letter-spacing:.08em;font-size:11px;font-weight:700}.hero h1{margin:5px 0 7px;font-size:27px}.hero p{opacity:.78;margin:0 0 16px}.badges{display:flex;gap:8px;flex-wrap:wrap}.badge{padding:5px 9px;border-radius:99px;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);font-size:12px}.actions{display:flex;gap:8px;margin-top:16px}button{border:1px solid var(--vscode-button-border,transparent);background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);border-radius:5px;padding:7px 10px;cursor:pointer}button:hover{background:var(--vscode-button-secondaryHoverBackground)}button.primary,.fix{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}button.primary:hover,.fix:hover{background:var(--vscode-button-hoverBackground)}.trust{margin:16px 0;padding:12px 14px;border-left:3px solid var(--vscode-editorWarning-foreground);background:var(--vscode-textBlockQuote-background)}section{margin-top:28px}h2{font-size:15px;text-transform:uppercase;letter-spacing:.04em;opacity:.9;border-bottom:1px solid var(--vscode-panel-border);padding-bottom:8px}h2 span{opacity:.55}.issue{border:1px solid var(--vscode-panel-border);border-left-width:4px;padding:14px 15px;margin:10px 0;border-radius:7px;background:var(--vscode-sideBar-background)}.issue.blocker{border-left-color:var(--vscode-errorForeground)}.issue.warning{border-left-color:var(--vscode-editorWarning-foreground)}.issue.info{border-left-color:var(--vscode-editorInfo-foreground)}.issue.pass{border-left-color:var(--vscode-testing-iconPassed)}.issue-top{display:flex;justify-content:space-between;gap:14px;align-items:center}.issue p{opacity:.78;line-height:1.5;margin:7px 0 0}.issue code{display:inline-block;margin-top:10px;padding:4px 7px;background:var(--vscode-textCodeBlock-background);border-radius:4px}.dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:currentColor;margin-right:8px}.footer{opacity:.55;font-size:12px;margin-top:30px}@media(max-width:640px){body{padding:16px}.hero{grid-template-columns:1fr}.score{width:100px;height:100px}}
</style></head>
<body><div class="wrap">
<div class="hero"><div class="score">${report.score}</div><div><div class="eyebrow">FreshClone setup scan</div><h1>${escapeHtml(report.projectName)} · ${escapeHtml(report.readiness)}</h1><p>${report.counts.blocker} blocker${report.counts.blocker===1?'':'s'}, ${report.counts.warning} warning${report.counts.warning===1?'':'s'} · scanned in ${report.durationMs} ms</p><div class="badges">${report.stack.map(s=>`<span class="badge">${escapeHtml(s)}</span>`).join('') || '<span class="badge">Unknown stack</span>'}</div><div class="actions"><button id="rescan">Rescan</button><button id="copy">Copy Markdown</button>${runButton}</div></div></div>
${trust}${cards}<div class="footer">Local-only scan. FreshClone does not send your source code, .env values, file contents, or diagnostics to a server.</div>
</div>
<script nonce="${n}">const vscode=acquireVsCodeApi();document.getElementById('rescan')?.addEventListener('click',()=>vscode.postMessage({type:'rescan'}));document.getElementById('copy')?.addEventListener('click',()=>vscode.postMessage({type:'copy'}));document.getElementById('run')?.addEventListener('click',()=>vscode.postMessage({type:'run'}));document.querySelectorAll('[data-fix]').forEach(b=>b.addEventListener('click',()=>vscode.postMessage({type:'fix',id:b.dataset.fix})));</script></body></html>`;
}

module.exports = { reportHtml };
