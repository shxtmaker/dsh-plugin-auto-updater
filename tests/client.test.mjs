import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const CLIENT_PATH = fileURLToPath(new URL('../lib/client.js', import.meta.url));
const PKG_PATH = fileURLToPath(new URL('../package.json', import.meta.url));

test('lib/client.js registers ModuleLoader factory matching package.json name and mounts both slots', () => {
  const pkg = JSON.parse(readFileSync(PKG_PATH, 'utf8'));
  const code = readFileSync(CLIENT_PATH, 'utf8');

  let loadedEntry = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          loadedEntry = entry;
        },
      },
    },
    console,
    navigator: { language: 'zh-CN' },
    URL,
    setInterval,
    clearInterval,
  };
  vm.runInNewContext(code, sandbox, { filename: CLIENT_PATH });

  assert.ok(loadedEntry, 'ModuleLoader.load must be called');
  assert.equal(loadedEntry.id, pkg.name, 'client module id must match package.json name');
  assert.equal(typeof loadedEntry.factory, 'function');

  // Minimal React stub to execute factory and render components
  const stubReact = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children };
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}];
    },
    useEffect() {},
    useCallback(fn) {
      return fn;
    },
    useRef(val) {
      return { current: val };
    },
  };

  const exports = loadedEntry.factory((id) => {
    if (id === 'react') return stubReact;
    throw new Error(`Unexpected module request: ${id}`);
  });

  assert.equal(exports.name, pkg.name);
  assert.deepEqual([...exports.inject], ['slots', 'locale']);

  const registeredSlots = [];
  const registeredLocales = [];
  const mockCtx = {
    effect(fn) {
      fn();
    },
    locale: {
      register(ns, dicts) {
        registeredLocales.push({ ns, dicts });
        return () => {};
      },
      bind(ns) {
        const zh = registeredLocales.find((x) => x.ns === ns)?.dicts?.zh ?? {};
        return (key) => zh[key] ?? key;
      },
    },
    slots: {
      inject(_name, fn) {
        fn();
      },
      register(meta, component) {
        registeredSlots.push({ meta, component });
        return () => {};
      },
    },
  };

  exports.apply(mockCtx);

  assert.equal(registeredLocales.length, 1);
  assert.equal(registeredLocales[0].ns, pkg.name);
  assert.ok(registeredLocales[0].dicts.zh.nav);
  assert.ok(registeredLocales[0].dicts.en.nav);

  const slotNames = registeredSlots.map((s) => s.meta.name).sort();
  assert.deepEqual(slotNames, ['settings.section', 'shell.overlay']);

  // Verify both components can be invoked cleanly without throwing
  const overlaySlot = registeredSlots.find((s) => s.meta.name === 'shell.overlay');
  const settingsSlot = registeredSlots.find((s) => s.meta.name === 'settings.section');
  assert.equal(overlaySlot.component({}), null); // silent before status arrives
  const settingsTree = settingsSlot.component({});
  assert.equal(settingsTree.type, 'div');
  assert.equal(settingsTree.props.className, 'dsu-page');
  assert.equal(settingsSlot.meta.label(), '插件智能更新');
});
