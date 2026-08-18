'use strict';

const vscode = require('vscode');
const path = require('path');
const fsp = require('fs/promises');
const { scanProject, reportMarkdown } = require('./core');
const { reportHtml } = require('./report');

let latestReport = null;
let reportPanel = null;
let statusItem = null;

class FreshCloneTreeProvider {
  constructor() { this._onDidChangeTreeData = new vscode.EventEmitter(); this.onDidChangeTreeData = this._onDidChangeTreeData.event; }
  refresh() { this._onDidChangeTreeData.fire(); }
  getTreeItem(element) { return element; }
  getChildren(element) {
    if (!latestReport) return [];
    if (!element) {
      const summary = new vscode.TreeItem(`${latestReport.score}/100 · ${latestReport.readiness}`, vscode.TreeItemCollapsibleState.None);
      summary.description = `${latestReport.counts.blocker} blockers · ${latestReport.counts.warning} warnings`;
      summary.iconPath = new vscode.ThemeIcon(latestReport.counts.blocker ? 'error' : latestReport.counts.warning ? 'warning' : 'pass-filled');
      summary.command = { command: 'freshclone.openReport', title: 'Open Full Report' };

      const order = [
        ['blocker', 'Blockers', 'error'],
        ['warning', 'Warnings', 'warning'],
        ['info', 'Notes', 'info'],
        ['pass', 'Ready', 'pass']
      ];
      const groups = order.filter(([sev]) => latestReport.issues.some(i => i.severity === sev)).map(([sev, label, icon]) => {
        const item = new vscode.TreeItem(`${label} (${latestReport.issues.filter(i => i.severity === sev).length})`, vscode.TreeItemCollapsibleState.Expanded);
        item.contextValue = `group:${sev}`;
        item.iconPath = new vscode.ThemeIcon(icon);
        item._severity = sev;
        return item;
      });
      return [summary, ...groups];
    }
    if (element._severity) {
      return latestReport.issues.filter(i => i.severity === element._severity).map(i => {
        const item = new vscode.TreeItem(i.title, vscode.TreeItemCollapsibleState.None);
        item.description = i.category;
        item.tooltip = new vscode.MarkdownString(`**${i.title}**\n\n${i.detail}${i.fix ? `\n\nFix: **${i.fix.label}**` : ''}`);
        item.iconPath = new vscode.ThemeIcon(i.severity === 'blocker' ? 'error' : i.severity === 'warning' ? 'warning' : i.severity === 'pass' ? 'pass-filled' : 'info');
        item.command = i.fix ? { command: 'freshclone.applyFix', title: i.fix.label, arguments: [i.id] } : { command: 'freshclone.openReport', title: 'Open Full Report' };
        return item;
      });
    }
    return [];
  }
}

function workspaceRoot() {
  const folder = vscode.workspace.workspaceFolders?.[0];
  return folder?.uri.fsPath || null;
}

async function doScan(provider, { quiet = false } = {}) {
  const root = workspaceRoot();
  if (!root) {
    if (!quiet) vscode.window.showInformationMessage('FreshClone needs an open project folder.');
    return null;
  }
  const config = vscode.workspace.getConfiguration('freshclone');
  return await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'FreshClone: scanning project…' }, async () => {
    try {
      latestReport = await scanProject(root, {
        trusted: vscode.workspace.isTrusted,
        checkPorts: config.get('checkPorts', true),
        envExampleFiles: config.get('envExampleFiles')
      });
      provider.refresh();
      updateStatus(config);
      if (reportPanel) reportPanel.webview.html = reportHtml(latestReport, reportPanel.webview);
      if (!quiet) {
        if (latestReport.counts.blocker) vscode.window.showWarningMessage(`FreshClone found ${latestReport.counts.blocker} setup blocker${latestReport.counts.blocker === 1 ? '' : 's'}.`, 'Open Report').then(x => x && vscode.commands.executeCommand('freshclone.openReport'));
        else vscode.window.setStatusBarMessage(`$(pass-filled) FreshClone: ${latestReport.score}/100`, 3500);
      }
      return latestReport;
    } catch (error) {
      vscode.window.showErrorMessage(`FreshClone scan failed: ${error.message || error}`);
      return null;
    }
  });
}

function updateStatus(config) {
  if (!statusItem) return;
  const show = config.get('showStatusBar', true);
  if (!show || !latestReport) { statusItem.hide(); return; }
  const icon = latestReport.counts.blocker ? '$(error)' : latestReport.counts.warning ? '$(warning)' : '$(pass-filled)';
  statusItem.text = `${icon} FreshClone ${latestReport.score}`;
  statusItem.tooltip = `${latestReport.readiness} · ${latestReport.counts.blocker} blockers · ${latestReport.counts.warning} warnings`;
  statusItem.command = 'freshclone.openReport';
  statusItem.show();
}

async function ensureReport(provider) {
  if (!latestReport) await doScan(provider, { quiet: true });
  return latestReport;
}

async function openReport(context, provider) {
  const report = await ensureReport(provider);
  if (!report) return;
  if (reportPanel) { reportPanel.reveal(vscode.ViewColumn.One); return; }
  reportPanel = vscode.window.createWebviewPanel('freshclone.report', 'FreshClone Setup Report', vscode.ViewColumn.One, { enableScripts: true, retainContextWhenHidden: true });
  reportPanel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'assets', 'icon.png');
  reportPanel.webview.html = reportHtml(report, reportPanel.webview);
  reportPanel.webview.onDidReceiveMessage(async message => {
    if (message.type === 'rescan') await doScan(provider, { quiet: true });
    if (message.type === 'copy') await copyReport(provider);
    if (message.type === 'run') await runProject(provider);
    if (message.type === 'fix') await applyFix(message.id, provider);
  });
  reportPanel.onDidDispose(() => { reportPanel = null; });
}

async function copyReport(provider) {
  const report = await ensureReport(provider);
  if (!report) return;
  await vscode.env.clipboard.writeText(reportMarkdown(report));
  vscode.window.setStatusBarMessage('$(check) FreshClone report copied', 2500);
}

async function runProject(provider) {
  const report = await ensureReport(provider);
  if (!report?.suggestedCommand) {
    vscode.window.showInformationMessage('FreshClone could not detect a dev/start command for this project.');
    return;
  }
  if (!vscode.workspace.isTrusted) {
    vscode.window.showWarningMessage('Trust this workspace before FreshClone runs terminal commands.');
    return;
  }
  if (report.counts.blocker) {
    const answer = await vscode.window.showWarningMessage(`FreshClone still sees ${report.counts.blocker} blocker${report.counts.blocker === 1 ? '' : 's'}. Run anyway?`, { modal: true }, 'Run anyway');
    if (answer !== 'Run anyway') return;
  }
  const terminal = vscode.window.createTerminal({ name: 'FreshClone Run', cwd: report.root });
  terminal.show();
  terminal.sendText(report.suggestedCommand, true);
}

async function applyFix(id, provider) {
  const report = await ensureReport(provider);
  const item = report?.issues.find(i => i.id === id);
  if (!item?.fix) return;
  if (!vscode.workspace.isTrusted && item.fix.type === 'terminal') {
    vscode.window.showWarningMessage('Trust this workspace before FreshClone runs terminal commands.');
    return;
  }
  if (item.fix.type === 'terminal') {
    const answer = await vscode.window.showInformationMessage(`Run this in a new terminal?\n${item.fix.command}`, { modal: true }, 'Run');
    if (answer !== 'Run') return;
    const terminal = vscode.window.createTerminal({ name: 'FreshClone Fix', cwd: report.root });
    terminal.show();
    terminal.sendText(item.fix.command, true);
    return;
  }
  if (item.fix.type === 'copyEnv') {
    const from = path.join(report.root, item.fix.from);
    const to = path.join(report.root, item.fix.to);
    try {
      await fsp.access(to);
      vscode.window.showWarningMessage(`${item.fix.to} already exists. FreshClone will not overwrite it.`);
      return;
    } catch {}
    const answer = await vscode.window.showInformationMessage(`Create ${item.fix.to} by copying ${item.fix.from}? Placeholder values may still need to be filled in.`, { modal: true }, 'Create file');
    if (answer !== 'Create file') return;
    await fsp.copyFile(from, to);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(to));
    await vscode.window.showTextDocument(doc);
    await doScan(provider, { quiet: true });
  }
}

function activate(context) {
  const provider = new FreshCloneTreeProvider();
  context.subscriptions.push(vscode.window.registerTreeDataProvider('freshclone.overview', provider));
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
  context.subscriptions.push(statusItem);

  context.subscriptions.push(vscode.commands.registerCommand('freshclone.scan', () => doScan(provider)));
  context.subscriptions.push(vscode.commands.registerCommand('freshclone.refresh', () => doScan(provider, { quiet: true })));
  context.subscriptions.push(vscode.commands.registerCommand('freshclone.openReport', () => openReport(context, provider)));
  context.subscriptions.push(vscode.commands.registerCommand('freshclone.copyReport', () => copyReport(provider)));
  context.subscriptions.push(vscode.commands.registerCommand('freshclone.runProject', () => runProject(provider)));
  context.subscriptions.push(vscode.commands.registerCommand('freshclone.applyFix', id => applyFix(id, provider)));

  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => doScan(provider, { quiet: true })));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
    if (e.affectsConfiguration('freshclone')) {
      updateStatus(vscode.workspace.getConfiguration('freshclone'));
    }
  }));

  const config = vscode.workspace.getConfiguration('freshclone');
  if (config.get('scanOnOpen', true) && workspaceRoot()) {
    setTimeout(() => doScan(provider, { quiet: true }), 900);
  }
}

function deactivate() {}

module.exports = { activate, deactivate };
