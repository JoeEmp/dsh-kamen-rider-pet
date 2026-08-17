/**
 * State-machine + render test for the desktop pet client half.
 *
 * Verifies the required behavior:
 *   running=false → idle (等待)
 *   running=true  → transform (变身) for 2000 ms
 *   after 2000 ms → run (奔跑), stays while running stays true
 *   running=false → idle again
 *
 * Run: node scripts/test-client.mjs
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const root = dirname(fileURLToPath(import.meta.url)) + '/..';

// Stub browser globals the component touches during render.
const loadCalls = [];
global.window = {
  innerWidth: 1200,
  innerHeight: 800,
  setTimeout: (...a) => setTimeout(...a),
  clearTimeout: (...a) => clearTimeout(...a),
  __ModuleLoader__: { load: (o) => loadCalls.push(o) },
};
global.localStorage = {
  getItem: () => null,
  setItem: () => {},
};

// The client bundle registers itself through window.__ModuleLoader__.load;
// require() it, then materialize the captured factory with stub externals.
require(join(root, 'lib/client.js'));
const { factory } = loadCalls[0];
const React = require(join(root, 'node_modules/react'));
const TestRenderer = require(join(root, 'node_modules/react-test-renderer'));
const { act } = TestRenderer;
const { PetOverlay } = factory((spec) => {
  if (spec === 'react') return React;
  if (spec === 'react/jsx-runtime') return require(join(root, 'node_modules/react/jsx-runtime'));
  throw new Error('unexpected require: ' + spec);
});

// frames as the bundle embeds them
const b64 = (f) => 'data:image/png;base64,' + readFileSync(join(root, 'assets', f)).toString('base64');
const frames = {
  FRAME_IDLE: b64('frame-idle.png'),
  FRAME_TRANSFORM: b64('frame-transform.png'),
  FRAME_RUN: b64('frame-run.png'),
};

// controllable running flag + useSessions stub
let running = false;
const listeners = new Set();
function emit() {
  for (const l of [...listeners]) l();
}
function setRunning(v) {
  running = v;
  emit();
}

function Harness() {
  const value = React.useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => running,
  );
  const useSessions = (sel) => sel({ current: 's1', byId: { s1: { running: value } } });
  return React.createElement(PetOverlay, { useSessions });
}

function snapshot(renderer) {
  const tree = renderer.toJSON(); // the component root is the .dsh-pet-root div
  const img = (tree.children ?? []).find((c) => c && typeof c === 'object' && c.type === 'img');
  const expand = (tree.children ?? []).find((c) => c && typeof c === 'object' && c.type === 'button' && c.props.className === 'dsh-pet-expand');
  const collapse = (tree.children ?? []).find((c) => c && typeof c === 'object' && c.type === 'button' && c.props.className === 'dsh-pet-collapse');
  return {
    phase: tree.props['data-phase'],
    collapsed: tree.props['data-collapsed'] === '' || tree.props['data-collapsed'] === true,
    src: img ? img.props.src : undefined,
    hasExpand: Boolean(expand),
    hasCollapse: Boolean(collapse),
  };
}

function findButton(renderer, className) {
  const root = renderer.root;
  let found = null;
  root.findAll((n) => {
    if (n.type === 'button' && n.props.className === className) {
      found = n;
      return true;
    }
    return false;
  });
  return found;
}

function assert(cond, msg) {
  if (!cond) {
    console.error('✗ FAIL:', msg);
    process.exitCode = 1;
  } else {
    console.log('✓', msg);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  setRunning(false);
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(Harness));
  });

  let s = snapshot(renderer);
  assert(s.phase === 'idle', `starts idle, got ${s.phase}`);
  assert(s.src === frames.FRAME_IDLE, 'idle shows the waiting frame');
  assert(!s.collapsed && s.hasCollapse, 'expanded by default with a collapse button');

  // model starts outputting → transform
  await act(async () => {
    setRunning(true);
  });
  s = snapshot(renderer);
  assert(s.phase === 'transform', `running → transform, got ${s.phase}`);
  assert(s.src === frames.FRAME_TRANSFORM, 'transform shows the transform frame');

  // wait past the 2 s window → run
  await act(async () => {
    await sleep(2100);
  });
  s = snapshot(renderer);
  assert(s.phase === 'run', `after 2000ms → run, got ${s.phase}`);
  assert(s.src === frames.FRAME_RUN, 'run shows the running frame');

  // stays running while the model keeps outputting
  await act(async () => {
    await sleep(1200);
  });
  s = snapshot(renderer);
  assert(s.phase === 'run', `stays run while running=true, got ${s.phase}`);

  // output ends → idle
  await act(async () => {
    setRunning(false);
  });
  s = snapshot(renderer);
  assert(s.phase === 'idle', `running=false → idle, got ${s.phase}`);
  assert(s.src === frames.FRAME_IDLE, 'back to the waiting frame');

  // second run: transform again (restart sequence)
  await act(async () => {
    setRunning(true);
  });
  s = snapshot(renderer);
  assert(s.phase === 'transform', `second run restarts transform, got ${s.phase}`);
  // stop mid-transform → abort to idle
  await act(async () => {
    await sleep(600);
    setRunning(false);
  });
  s = snapshot(renderer);
  assert(s.phase === 'idle', `mid-transform stop aborts to idle, got ${s.phase}`);

  // …and the aborted timer must NOT later flip to run
  await act(async () => {
    await sleep(1800);
  });
  s = snapshot(renderer);
  assert(s.phase === 'idle', `aborted timer stays idle, got ${s.phase}`);

  // collapse → expand round trip
  await act(async () => {
    findButton(renderer, 'dsh-pet-collapse').props.onClick();
  });
  s = snapshot(renderer);
  assert(s.collapsed && s.hasExpand && !s.hasCollapse && s.src === undefined,
    'collapse hides the sprite and shows the expand button');
  await act(async () => {
    findButton(renderer, 'dsh-pet-expand').props.onClick();
  });
  s = snapshot(renderer);
  assert(!s.collapsed && s.hasCollapse && s.src === frames.FRAME_IDLE,
    'expand restores the sprite');

  console.log(process.exitCode ? '\nSOME CHECKS FAILED' : '\nALL CHECKS PASSED');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
