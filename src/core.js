'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const SEVERITY_WEIGHT = { blocker: 18, warning: 7, info: 0, pass: 0 };
const IGNORE_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'out', '.venv', 'venv', 'target', 'vendor']);

async function exists(p) {
  try { await fsp.access(p); return true; } catch { return false; }
}

async function readText(p, maxBytes = 512 * 1024) {
  try {
    const st = await fsp.stat(p);
    if (!st.isFile() || st.size > maxBytes) return null;
    return await fsp.readFile(p, 'utf8');
  } catch { return null; }
}

async function readJson(p) {
  const raw = await readText(p);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function normalizeVersion(raw) {
  const m = String(raw || '').match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2] || 0), patch: Number(m[3] || 0), text: `${m[1]}.${m[2] || 0}.${m[3] || 0}` };
}

function simpleSatisfies(versionRaw, rangeRaw) {
  const v = normalizeVersion(versionRaw);
  if (!v || !rangeRaw) return true;
  const range = String(rangeRaw).trim();
  if (!range || range === '*' || /^latest$/i.test(range)) return true;

  // Handle common OR ranges such as ">=18 <21 || >=22".
  if (range.includes('||')) return range.split('||').some(part => simpleSatisfies(versionRaw, part.trim()));

  // Handle conjunctions of comparator tokens. Bare versions are handled below.
  const comparators = [...range.matchAll(/(>=|<=|>|<)\s*v?(\d+(?:\.\d+){0,2})/g)];
  if (comparators.length) {
    return comparators.every(([, op, raw]) => {
      const target = normalizeVersion(raw);
      if (!target) return true;
      const c = compare(v, target);
      return op === '>=' ? c >= 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c < 0;
    });
  }

  const first = normalizeVersion(range);
  if (!first) return true;
  if (/^\s*\^/.test(range)) {
    if (first.major > 0) return v.major === first.major && compare(v, first) >= 0;
    if (first.minor > 0) return v.major === 0 && v.minor === first.minor && compare(v, first) >= 0;
    return v.major === 0 && v.minor === 0 && v.patch === first.patch;
  }
  if (/^\s*~/.test(range)) return v.major === first.major && v.minor === first.minor && compare(v, first) >= 0;
  if (/^[v=]?\d+(?:\.x)?\s*$/i.test(range)) return v.major === first.major;
  if (/^[v=]?\d+\.\d+(?:\.x)?\s*$/i.test(range)) return v.major === first.major && v.minor === first.minor;
  return v.major === first.major && v.minor === first.minor && v.patch === first.patch;
}

function compare(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

function parseEnvKeys(text) {
  const keys = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (m) keys.add(m[1]);
  }
  return keys;
}

function quoteShell(p) {
  if (process.platform === 'win32') return `"${String(p).replace(/"/g, '\\"')}"`;
  return `'${String(p).replace(/'/g, `'\\''`)}'`;
}

async function runCommand(command, args, cwd, timeoutMs = 2500) {
  return await new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let child;
    try {
      const executable = process.platform === 'win32' && ['npm', 'pnpm', 'yarn', 'bun', 'corepack'].includes(command) ? `${command}.cmd` : command;
      child = spawn(executable, args, { cwd, windowsHide: true, shell: false, env: process.env });
    } catch (error) {
      return resolve({ ok: false, code: null, stdout: '', stderr: String(error.message || error) });
    }
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { child.kill(); } catch {}
        resolve({ ok: false, code: null, stdout, stderr: stderr || 'Timed out' });
      }
    }, timeoutMs);
    child.stdout?.on('data', d => { if (stdout.length < 32_000) stdout += d.toString(); });
    child.stderr?.on('data', d => { if (stderr.length < 32_000) stderr += d.toString(); });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, code: null, stdout, stderr: String(error.message || error) });
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

async function isPortOpen(port) {
  return await new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const done = (value) => { try { socket.destroy(); } catch {} resolve(value); };
    socket.setTimeout(350);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function issue(id, severity, category, title, detail, extra = {}) {
  return { id, severity, category, title, detail, ...extra };
}

function lockfileManager(name) {
  return ({ 'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm', 'yarn.lock': 'yarn', 'pnpm-lock.yaml': 'pnpm', 'bun.lockb': 'bun', 'bun.lock': 'bun' })[name];
}

const KNOWN_PACKAGE_MANAGERS = new Set(['npm', 'yarn', 'pnpm', 'bun']);

function safeWorkspacePath(root, relativePath) {
  if (!relativePath || path.isAbsolute(relativePath)) return null;
  const resolved = path.resolve(root, relativePath);
  const rootResolved = path.resolve(root);
  if (resolved === rootResolved || resolved.startsWith(rootResolved + path.sep)) return resolved;
  return null;
}

function envTargetForTemplate(name) {
  const raw = String(name || '');
  for (const suffix of ['.example', '.sample', '.template']) {
    if (raw.endsWith(suffix)) return raw.slice(0, -suffix.length) || '.env';
  }
  return '.env';
}

function installCommand(manager) {
  return ({ npm: 'npm install', yarn: 'yarn install', pnpm: 'pnpm install', bun: 'bun install' })[manager] || 'npm install';
}

function runScriptCommand(manager, script) {
  if (!script) return null;
  if (manager === 'yarn') return `yarn ${script}`;
  if (manager === 'pnpm') return `pnpm ${script}`;
  if (manager === 'bun') return `bun run ${script}`;
  return `npm run ${script}`;
}

function detectSuggestedScript(scripts = {}) {
  for (const name of ['dev', 'start', 'serve', 'develop', 'preview']) if (scripts[name]) return name;
  return null;
}

function inferNodePorts(pkg, scriptText = '') {
  const ports = new Set();
  for (const m of String(scriptText).matchAll(/(?:--port(?:=|\s+)|PORT=)(\d{2,5})/g)) ports.add(Number(m[1]));
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  if (deps.next) ports.add(3000);
  if (deps.vite) ports.add(5173);
  if (deps['react-scripts']) ports.add(3000);
  if (deps['@angular/core']) ports.add(4200);
  if (deps['@nestjs/core']) ports.add(3000);
  return [...ports].filter(p => p > 0 && p < 65536);
}

async function findFiles(root, wantedNames, maxDepth = 3) {
  const found = [];
  async function walk(dir, depth) {
    if (depth > maxDepth) return;
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (ent.isDirectory()) {
        if (!IGNORE_DIRS.has(ent.name) && !ent.name.startsWith('.git')) await walk(path.join(dir, ent.name), depth + 1);
      } else if (wantedNames.has(ent.name)) {
        found.push(path.join(dir, ent.name));
      }
    }
  }
  await walk(root, 0);
  return found;
}

async function scanNode(root, trusted, checkPorts, issues, stack) {
  const pkgPath = path.join(root, 'package.json');
  if (!(await exists(pkgPath))) return null;
  const pkg = await readJson(pkgPath);
  stack.push('Node.js');
  if (!pkg) {
    issues.push(issue('node.package.invalid', 'blocker', 'Dependencies', 'package.json is not valid JSON', 'VS Code can open it, but package managers will fail until the JSON is fixed.', { file: 'package.json' }));
    return null;
  }

  const lockfiles = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock'];
  const present = [];
  for (const l of lockfiles) if (await exists(path.join(root, l))) present.push(l);
  const managers = [...new Set(present.map(lockfileManager).filter(Boolean))];
  const declaredRaw = typeof pkg.packageManager === 'string' ? pkg.packageManager.split('@')[0].trim() : null;
  const declared = declaredRaw && KNOWN_PACKAGE_MANAGERS.has(declaredRaw) ? declaredRaw : null;
  const manager = declared || managers[0] || 'npm';

  if (declaredRaw && !declared) {
    issues.push(issue('node.manager.unknown', 'warning', 'Dependencies', `Unknown package manager declared: ${declaredRaw}`, 'FreshClone will not execute arbitrary package-manager names from project metadata. It will use the lockfile when possible, otherwise npm.'));
  }
  if (managers.length > 1) {
    issues.push(issue('node.lockfiles.multiple', 'warning', 'Dependencies', `Multiple package managers detected: ${managers.join(', ')}`, `Lockfiles disagree (${present.join(', ')}). A fresh install can produce different dependency trees depending on the command used.`));
  }
  if (declared && managers.length && !managers.includes(declared)) {
    issues.push(issue('node.manager.mismatch', 'warning', 'Dependencies', `packageManager says ${declared}, but the lockfile says ${managers[0]}`, 'Use one package manager consistently or update the packageManager field/lockfile.', { file: 'package.json' }));
  }

  if (trusted) {
    const runtime = await runCommand('node', ['--version'], root);
    if (!runtime.ok) {
      issues.push(issue('node.runtime.missing', 'blocker', 'Runtime', 'Node.js is not available on PATH', 'This project has package.json but FreshClone could not run node --version. Install the project’s required Node version and restart VS Code.'));
    } else {
      const nvmrc = (await readText(path.join(root, '.nvmrc')))?.trim();
      const nodeVersionFile = (await readText(path.join(root, '.node-version')))?.trim();
      const expected = nvmrc || nodeVersionFile || pkg.engines?.node;
      if (expected && !simpleSatisfies(runtime.stdout, expected)) {
        issues.push(issue('node.runtime.version', 'blocker', 'Runtime', `Node ${runtime.stdout.replace(/^v/, '')} does not match ${expected}`, 'Switch to the version requested by .nvmrc, .node-version, or package.json engines before installing dependencies.'));
      } else {
        issues.push(issue('node.runtime.ok', 'pass', 'Runtime', `Node ${runtime.stdout.replace(/^v/, '')} is available`, expected ? `Matches the project requirement ${expected}.` : 'No conflicting Node version requirement was found.'));
      }
    }

    const pm = await runCommand(manager, ['--version'], root);
    if (!pm.ok) {
      issues.push(issue('node.manager.missing', 'blocker', 'Dependencies', `${manager} is not available on PATH`, `FreshClone detected ${manager} for this project, but '${manager} --version' failed.`));
    } else {
      issues.push(issue('node.manager.ok', 'pass', 'Dependencies', `${manager} ${pm.stdout.split(/\s+/)[0]} is available`, 'Package manager is ready.'));
    }
  } else {
    issues.push(issue('trust.node.skipped', 'info', 'Security', 'Runtime checks paused in Restricted Mode', 'Trust the workspace to let FreshClone check Node, package managers, and ports.'));
  }

  const depCount = Object.keys(pkg.dependencies || {}).length + Object.keys(pkg.devDependencies || {}).length;
  const hasNodeModules = await exists(path.join(root, 'node_modules'));
  const hasYarnPnp = manager === 'yarn' && ((await exists(path.join(root, '.pnp.cjs'))) || (await exists(path.join(root, '.pnp.js'))));
  if (depCount > 0 && !hasNodeModules && !hasYarnPnp) {
    issues.push(issue('node.dependencies.missing', 'blocker', 'Dependencies', 'Dependencies are not installed', `package.json declares ${depCount} dependencies/devDependencies, but no installed dependency state was found.`, { fix: { type: 'terminal', label: `Run ${installCommand(manager)}`, command: installCommand(manager) } }));
  } else if (depCount > 0) {
    issues.push(issue('node.dependencies.present', 'pass', 'Dependencies', hasYarnPnp ? 'Yarn Plug’n’Play state is present' : 'node_modules is present', hasYarnPnp ? 'FreshClone found a Yarn Plug’n’Play install state.' : 'FreshClone found an installed dependency directory.'));
  }

  const script = detectSuggestedScript(pkg.scripts || {});
  const command = runScriptCommand(manager, script);
  if (script) {
    issues.push(issue('node.start.detected', 'pass', 'Startup', `Detected start script: ${script}`, command, { command }));
  } else {
    issues.push(issue('node.start.missing', 'warning', 'Startup', 'No obvious dev/start script found', 'FreshClone looked for dev, start, serve, develop, and preview in package.json.', { file: 'package.json' }));
  }

  if (trusted && checkPorts && script) {
    const scriptText = pkg.scripts?.[script] || '';
    for (const port of inferNodePorts(pkg, scriptText)) {
      if (await isPortOpen(port)) {
        issues.push(issue(`port.${port}.busy`, 'warning', 'Ports', `Port ${port} is already in use`, 'Your likely development port is accepting connections already. The project may fail with an “address already in use” error.', { port }));
      } else {
        issues.push(issue(`port.${port}.free`, 'pass', 'Ports', `Port ${port} looks free`, 'No listener responded on localhost during the scan.', { port }));
      }
    }
  }
  return { manager, script, command, pkg };
}

async function scanEnv(root, envExampleFiles, issues) {
  let template = null;
  for (const name of envExampleFiles) {
    const p = safeWorkspacePath(root, name);
    if (p && await exists(p)) { template = { name, path: p }; break; }
  }
  if (!template) return;
  const text = await readText(template.path);
  const expected = parseEnvKeys(text);
  if (!expected.size) return;
  const targetName = envTargetForTemplate(template.name);
  const envPath = safeWorkspacePath(root, targetName);
  if (!envPath) return;
  if (!(await exists(envPath))) {
    issues.push(issue('env.file.missing', 'blocker', 'Environment', `${targetName} is missing (${expected.size} expected keys)`, `${template.name} defines ${expected.size} environment-variable names. FreshClone does not inspect or upload secret values.`, { fix: { type: 'copyEnv', label: `Create ${targetName} from ${template.name}`, from: template.name, to: targetName }, file: template.name }));
    return;
  }
  const actual = parseEnvKeys(await readText(envPath));
  const missing = [...expected].filter(k => !actual.has(k));
  if (missing.length) {
    issues.push(issue('env.keys.missing', 'blocker', 'Environment', `${missing.length} environment variable${missing.length === 1 ? '' : 's'} missing`, `Missing names: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ` +${missing.length - 10} more` : ''}. Values are never included in the report.`, { file: targetName }));
  } else {
    issues.push(issue('env.keys.ok', 'pass', 'Environment', `All ${expected.size} template env keys are present`, `Compared variable names in ${template.name} against ${targetName} locally.`));
  }
}

async function scanPython(root, trusted, issues, stack) {
  const hasPyproject = await exists(path.join(root, 'pyproject.toml'));
  const hasReq = await exists(path.join(root, 'requirements.txt'));
  const hasPipfile = await exists(path.join(root, 'Pipfile'));
  if (!hasPyproject && !hasReq && !hasPipfile) return;
  stack.push('Python');
  if (trusted) {
    let result = await runCommand(process.platform === 'win32' ? 'python' : 'python3', ['--version'], root);
    if (!result.ok && process.platform !== 'win32') result = await runCommand('python', ['--version'], root);
    if (!result.ok) issues.push(issue('python.runtime.missing', 'blocker', 'Runtime', 'Python is not available on PATH', 'A Python project file was found, but FreshClone could not run python --version.'));
    else issues.push(issue('python.runtime.ok', 'pass', 'Runtime', result.stdout || result.stderr, 'Python runtime is available.'));
  }
  const hasVenv = await exists(path.join(root, '.venv')) || await exists(path.join(root, 'venv'));
  if (!hasVenv) {
    const cmd = hasReq ? `${process.platform === 'win32' ? 'python' : 'python3'} -m venv .venv && ${process.platform === 'win32' ? '.venv\\Scripts\\python' : '.venv/bin/python'} -m pip install -r requirements.txt` : null;
    issues.push(issue('python.venv.missing', 'warning', 'Dependencies', 'No local Python virtual environment found', 'FreshClone looked for .venv and venv. The project may intentionally use another environment manager.', cmd ? { fix: { type: 'terminal', label: 'Create .venv and install requirements', command: cmd } } : {}));
  } else {
    issues.push(issue('python.venv.present', 'pass', 'Dependencies', 'Python virtual environment found', 'FreshClone found .venv or venv.'));
  }
}

async function scanToolProject(root, trusted, issues, stack, spec) {
  const found = [];
  for (const marker of spec.markers) if (await exists(path.join(root, marker))) found.push(marker);
  if (!found.length) return;
  stack.push(spec.stack);
  if (!trusted) return;
  const result = await runCommand(spec.command, spec.args || ['--version'], root);
  if (!result.ok) issues.push(issue(`${spec.id}.missing`, 'blocker', 'Runtime', `${spec.label} is not available on PATH`, `Detected ${found.join(', ')}, but '${spec.command} ${(spec.args || ['--version']).join(' ')}' failed.`));
  else issues.push(issue(`${spec.id}.ok`, 'pass', 'Runtime', `${spec.label} is available`, (result.stdout || result.stderr).split(/\r?\n/)[0] || 'Version command succeeded.'));
}

async function scanDocker(root, trusted, issues, stack) {
  const compose = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];
  const hasCompose = (await Promise.all(compose.map(n => exists(path.join(root, n))))).some(Boolean);
  const hasDockerfile = await exists(path.join(root, 'Dockerfile'));
  if (!hasCompose && !hasDockerfile) return;
  stack.push('Docker');
  if (!trusted) return;
  const result = await runCommand('docker', ['--version'], root);
  if (!result.ok) issues.push(issue('docker.runtime.missing', 'blocker', 'Runtime', 'Docker CLI is not available', 'Docker files are present, but docker --version failed.'));
  else {
    issues.push(issue('docker.runtime.ok', 'pass', 'Runtime', 'Docker CLI is available', result.stdout || 'docker --version succeeded.'));
    const daemon = await runCommand('docker', ['info', '--format', '{{.ServerVersion}}'], root, 3500);
    if (!daemon.ok) issues.push(issue('docker.daemon.unavailable', 'warning', 'Runtime', 'Docker daemon is not responding', 'The Docker CLI exists, but FreshClone could not query the Docker engine. Start Docker Desktop or your Docker service if this project needs containers.'));
    else issues.push(issue('docker.daemon.ok', 'pass', 'Runtime', 'Docker daemon is responding', daemon.stdout ? `Server ${daemon.stdout}` : 'docker info succeeded.'));
  }
  if (hasCompose && result.ok) {
    const composeResult = await runCommand('docker', ['compose', 'version'], root);
    if (!composeResult.ok) issues.push(issue('docker.compose.missing', 'warning', 'Runtime', 'Docker Compose is not available', 'A compose file exists, but docker compose version failed.'));
  }
}

async function scanGit(root, issues) {
  const gitmodules = path.join(root, '.gitmodules');
  if (!(await exists(gitmodules))) return;
  const text = await readText(gitmodules);
  const paths = [...String(text || '').matchAll(/^\s*path\s*=\s*(.+)\s*$/gm)].map(m => m[1].trim());
  const missing = [];
  for (const rel of paths) {
    const full = safeWorkspacePath(root, rel);
    if (!full) continue;
    let entries = [];
    try { entries = await fsp.readdir(full); } catch {}
    if (!entries.length) missing.push(rel);
  }
  if (missing.length) {
    issues.push(issue('git.submodules.missing', 'blocker', 'Git', `${missing.length} Git submodule${missing.length === 1 ? '' : 's'} not initialized`, missing.join(', '), { fix: { type: 'terminal', label: 'Initialize Git submodules', command: 'git submodule update --init --recursive' } }));
  } else {
    issues.push(issue('git.submodules.ok', 'pass', 'Git', 'Git submodules look initialized', `${paths.length} submodule path${paths.length === 1 ? '' : 's'} checked.`));
  }
}

function summarize(issues) {
  const counts = { blocker: 0, warning: 0, info: 0, pass: 0 };
  for (const i of issues) counts[i.severity] = (counts[i.severity] || 0) + 1;
  const score = Math.max(0, Math.min(100, 100 - counts.blocker * SEVERITY_WEIGHT.blocker - counts.warning * SEVERITY_WEIGHT.warning));
  const readiness = counts.blocker ? 'Blocked' : counts.warning ? 'Needs attention' : 'Ready';
  return { counts, score, readiness };
}

async function scanProject(root, options = {}) {
  const trusted = options.trusted !== false;
  const checkPorts = options.checkPorts !== false;
  const envExampleFiles = options.envExampleFiles || ['.env.example', '.env.sample', '.env.template', '.env.local.example'];
  const issues = [];
  const stack = [];
  const startedAt = Date.now();

  const node = await scanNode(root, trusted, checkPorts, issues, stack);
  await scanEnv(root, envExampleFiles, issues);
  await scanPython(root, trusted, issues, stack);
  await scanDocker(root, trusted, issues, stack);
  await scanToolProject(root, trusted, issues, stack, { id: 'go', stack: 'Go', label: 'Go', markers: ['go.mod'], command: 'go', args: ['version'] });
  await scanToolProject(root, trusted, issues, stack, { id: 'rust', stack: 'Rust', label: 'Cargo/Rust', markers: ['Cargo.toml'], command: 'cargo', args: ['--version'] });
  await scanToolProject(root, trusted, issues, stack, { id: 'java', stack: 'Java', label: 'Java', markers: ['pom.xml', 'build.gradle', 'build.gradle.kts', 'gradlew'], command: 'java', args: ['--version'] });

  const dotnetMarkers = new Set(['global.json']);
  const dotnetFiles = await findFiles(root, dotnetMarkers, 1);
  let csprojFound = false;
  try {
    const ents = await fsp.readdir(root);
    csprojFound = ents.some(n => n.endsWith('.csproj') || n.endsWith('.sln'));
  } catch {}
  if (dotnetFiles.length || csprojFound) {
    stack.push('.NET');
    if (trusted) {
      const result = await runCommand('dotnet', ['--version'], root);
      if (!result.ok) issues.push(issue('dotnet.missing', 'blocker', 'Runtime', '.NET SDK is not available on PATH', 'Detected a .NET solution/project, but dotnet --version failed.'));
      else issues.push(issue('dotnet.ok', 'pass', 'Runtime', `.NET SDK ${result.stdout}`, 'dotnet is available.'));
    }
  }

  await scanGit(root, issues);

  if (!stack.length) {
    issues.push(issue('project.unknown', 'info', 'Project', 'No supported project manifest detected', 'FreshClone currently recognizes Node/JS/TS, Python, Docker, Go, Rust, Java, and .NET project markers.'));
  }
  if (!trusted && !issues.some(i => i.id.startsWith('trust.'))) {
    issues.push(issue('trust.generic.skipped', 'info', 'Security', 'Command-based checks paused in Restricted Mode', 'FreshClone will not execute runtime or package-manager checks until the workspace is trusted.'));
  }

  const summary = summarize(issues);
  return {
    root,
    projectName: path.basename(root),
    trusted,
    stack: [...new Set(stack)],
    issues,
    ...summary,
    suggestedCommand: node?.command || null,
    durationMs: Date.now() - startedAt,
    scannedAt: new Date().toISOString()
  };
}

function reportMarkdown(report) {
  const lines = [
    `# FreshClone report — ${report.projectName}`,
    '',
    `**Score:** ${report.score}/100  `,
    `**Status:** ${report.readiness}  `,
    `**Stack:** ${report.stack.length ? report.stack.join(', ') : 'Unknown'}  `,
    `**Workspace trust:** ${report.trusted ? 'Trusted' : 'Restricted Mode'}  `,
    '',
    '> FreshClone runs locally. Environment-variable values are not included in this report.',
    ''
  ];
  for (const sev of ['blocker', 'warning', 'info', 'pass']) {
    const group = report.issues.filter(i => i.severity === sev);
    if (!group.length) continue;
    lines.push(`## ${sev[0].toUpperCase() + sev.slice(1)}${group.length === 1 ? '' : 's'}`, '');
    for (const i of group) {
      lines.push(`- **${i.title}** — ${i.detail}`);
      if (i.fix?.command) lines.push(`  - Suggested command: \`${i.fix.command}\``);
    }
    lines.push('');
  }
  return lines.join('\n');
}

module.exports = {
  scanProject,
  reportMarkdown,
  parseEnvKeys,
  normalizeVersion,
  envTargetForTemplate,
  safeWorkspacePath,
  simpleSatisfies,
  detectSuggestedScript,
  inferNodePorts,
  summarize,
  installCommand,
  runScriptCommand,
  quoteShell
};
