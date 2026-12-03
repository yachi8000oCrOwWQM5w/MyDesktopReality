'use strict';
/* 开放插件系统（接口版本 v1）
 * 桌宠插件 API，适配本项目的 Electron 主进程。
 * 只读取用户插件目录与内置 plugins/；插件拥有和桌宠一样的本机权限，只加载用户启用的。
 */
const fs = require('fs');
const path = require('path');
const { app, shell, BrowserWindow, ipcMain } = require('electron');

const API_VERSION = 1;
const LOG_NAME = 'plugins.log';

class PluginHost {
  constructor(opts) {
    this.builtinDir = opts.builtinDir || path.join(__dirname, 'plugins');
    this.userDir = opts.userDir || path.join(app.getPath('userData'), 'plugins');
    this.statePath = opts.statePath || path.join(app.getPath('userData'), 'plugins.json');
    this.logPath = opts.logPath || path.join(app.getPath('userData'), LOG_NAME);
    this.dataRoot = opts.dataRoot || app.getPath('userData');  // 插件自己的数据目录跟随用户设置
    this.menu = opts.menu || null;          // (items) => void  重建右键菜单
    this.getWin = opts.getWin || (() => null);
    this.getSettings = opts.getSettings || (() => ({}));
    this.pet = opts.pet || {};              // { say, trigger, isVisible, getBounds }
    this.onStateChanged = opts.onStateChanged || (() => {});

    this.found = [];                        // { id, dir, manifest, error, enabled }
    this.active = new Map();                // id -> { api, disposers, timers, menuItems, windows }
    this.enabled = new Set();
    this._listenerSets = {
      'chat:before': new Set(), 'chat:reply': new Set(), 'remind': new Set(),
      'settings:changed': new Set(), 'pet:loaded': new Set(),
      'pet:visibility': new Set(), 'quit': new Set(),
      // NEW-P-1: api.characters.on('switch') 转调此通道，补上对应监听器集合
      'character-changed': new Set()
    };
    this._ipcHandlers = new Map();          // channel -> fn
    this._loadState();
  }

  _loadState() {
    try {
      const data = JSON.parse(fs.readFileSync(this.statePath, 'utf-8'));
      if (data && Array.isArray(data.enabled)) this.enabled = new Set(data.enabled.map(String));
    } catch (e) {
      try { fs.writeFileSync(this.statePath, JSON.stringify({ enabled: [] }, null, 2), 'utf-8'); } catch (e2) {}
    }
  }

  _saveState() {
    try {
      fs.writeFileSync(this.statePath, JSON.stringify({ enabled: [...this.enabled] }, null, 2), 'utf-8');
    } catch (e) {}
  }

  log(...parts) {
    const line = '[' + new Date().toISOString() + '] ' + parts.map((x) => {
      if (typeof x === 'string') return x;
      try { return JSON.stringify(x); } catch (e) { return String(x); }
    }).join(' ') + '\n';
    try { fs.appendFileSync(this.logPath, line, 'utf-8'); } catch (e) {}
  }

  warn(...parts) { this.log('[警告]', ...parts); }

  scan() {
    this.found = [];
    const seen = new Set();
    for (const base of [this.builtinDir, this.userDir]) {
      let names = [];
      try { names = fs.readdirSync(base); } catch (e) { continue; }
      for (const name of names) {
        const dir = path.join(base, name);
        try {
          if (!fs.statSync(dir).isDirectory()) continue;
          const manifestPath = path.join(dir, 'plugin.json');
          if (!fs.existsSync(manifestPath)) continue;
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
          const id = String(manifest.id || '').trim();
          if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) {
            this.found.push({ id: name, dir, manifest, error: 'id 不合法（只能用字母数字 . _ -）', enabled: false });
            continue;
          }
          if (seen.has(id)) {
            this.found.push({ id, dir, manifest, error: 'id 重复', enabled: false });
            continue;
          }
          seen.add(id);
          const need = Number(manifest.apiVersion || 1);
          const error = need > API_VERSION ? `需要接口版本 ${need}，当前支持 ${API_VERSION}` : '';
          this.found.push({
            id, dir, manifest, error,
            enabled: !error && this.enabled.has(id),
            builtin: base === this.builtinDir
          });
        } catch (e) {
          this.found.push({ id: name, dir, error: '清单解析失败：' + e.message, enabled: false });
        }
      }
    }
    return this.found;
  }

  list() { return this.scan(); }

  setEnabled(id, on) {
    const item = this.found.find((x) => x.id === id);
    if (on && (!item || item.error)) return false;
    if (on) this.enabled.add(id); else this.enabled.delete(id);
    this._saveState();
    if (on) this.enable(id); else this.disable(id);
    this.onStateChanged();
    return true;
  }

  enable(id) {
    if (this.active.has(id)) return true;
    const item = this.found.find((x) => x.id === id);
    if (!item || item.error) return false;
    const entry = {
      api: null, disposers: [], timers: new Set(), menuItems: new Set(),
      windows: new Set(), ipc: new Set(), rendererScripts: []
    };
    try {
      const api = this._makeApi(id, item, entry);
      entry.api = api;
      const mainFile = path.join(item.dir, String(item.manifest.main || 'main.js'));
      const resolved = path.resolve(mainFile);
      if (!resolved.startsWith(path.resolve(item.dir) + path.sep)) throw new Error('main 不在插件文件夹内');
      // 清除 require 缓存，保证重新加载能读到新代码
      delete require.cache[require.resolve(resolved)];
      const mod = require(resolved);
      if (typeof mod.activate !== 'function') throw new Error('没有导出 activate 函数');
      entry.module = mod;
      const result = mod.activate(api);
      // activate 可以是 async：不等待完成，但捕获 rejection
      if (result && typeof result.then === 'function') result.catch((e) => this.warn(id, '异步启用失败', e.message));
      this.active.set(id, entry);
      this.log('已启用', id, item.manifest.version || '');
      this._pushRendererScript(item);
      this._rebuildMenu();
      return true;
    } catch (e) {
      this.warn('启用失败', id, e.message);
      // M-5: 失败路径与 disable() 同一套清理——activate 可能已注册 ipc handler /
      // 事件监听 / 定时器，只清 timers/menuItems/disposers 会让残影永久留在
      // _ipcHandlers 与 _listenerSets 里，仍可被 plugins:invoke 调到。
      this._teardown(id, entry);
      this.active.delete(id);
      return false;
    }
  }

  // 插件卸载共用清理：停定时器/菜单/窗口/IPC handler/事件监听。
  // disable() 与 enable() 失败路径都走这里，保证两边行为一致。
  _teardown(id, entry) {
    // 清掉插件注册的换装，避免停用/启用失败后右键菜单残留失效衣服
    if (this.pet && this.pet.clearOutfits) {
      try { this.pet.clearOutfits(id); } catch (e) {}
    }
    this._disposeEntry(entry);
    for (const ch of entry.ipc || []) {
      this._ipcHandlers.delete(ch);
      try { ipcMain.removeAllListeners('plugin:' + ch); } catch (e) {}
    }
    for (const win of entry.windows || []) { try { if (!win.isDestroyed()) win.close(); } catch (e) {} }
    if (entry.api && entry.api.events) {
      for (const set of Object.values(this._listenerSets)) {
        for (const fn of Array.from(set)) {
          if (fn && fn.__plugin === id) set.delete(fn);
        }
      }
    }
  }

  disable(id) {
    const entry = this.active.get(id);
    if (!entry) return;
    try {
      if (entry.module && typeof entry.module.deactivate === 'function') entry.module.deactivate();
    } catch (e) { this.warn('停用出错', id, e.message); }
    this._teardown(id, entry);
    this.unloadRendererScript(id);
    this.active.delete(id);
    this.log('已停用', id);
    this._rebuildMenu();
  }

  reload(id) { this.disable(id); this.scan(); return this.enable(id); }

  enableAll() {
    this.scan();
    for (const item of this.found) if (item.enabled && !item.error) this.enable(item.id);
  }

  disableAll() {
    for (const id of Array.from(this.active.keys())) this.disable(id);
  }

  _disposeEntry(entry) {
    for (const t of entry.timers || []) { try { clearTimeout(t); clearInterval(t); } catch (e) {} }
    for (const mi of entry.menuItems || []) { try { mi.remove(); } catch (e) {} }
    for (const fn of entry.disposers || []) { try { fn(); } catch (e) {} }
  }

  _rebuildMenu() {
    if (this.menu) {
      try { this.menu(this.activeMenuItems()); } catch (e) { this.warn('菜单重建失败', e.message); }
    }
  }

  activeMenuItems() {
    const out = [];
    for (const entry of this.active.values()) {
      for (const mi of entry.menuItems) if (mi.item) out.push(mi.item);
    }
    return out;
  }

  _makeApi(id, item, entry) {
    const self = this;
    const dataDir = path.join(this.dataRoot || app.getPath('userData'), 'plugin-data', id);
    const storageFile = path.join(dataDir, 'storage.json');
    let storage = {};
    try { storage = JSON.parse(fs.readFileSync(storageFile, 'utf-8')) || {}; } catch (e) {}
    const saveStorage = () => {
      try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(storageFile, JSON.stringify(storage, null, 2), 'utf-8'); }
      catch (e) { self.warn(id, '保存数据失败', e.message); }
    };
    // 插件敏感操作审计：写入 plugins.log，方便用户看清哪个插件在切角色/装包/改音色。
    // 只记日志、不改变行为——插件本身就有这些能力（用户主动授权），这里只提供可观测性。
    const audit = (action, detail = '') => {
      const d = typeof detail === 'string' ? detail : (() => { try { return JSON.stringify(detail); } catch (e) { return String(detail); } })();
      self.log('[插件审计]', '[' + id + ']', action, d.slice(0, 240));
    };

    const api = {
      id, dir: item.dir, dataDir, apiVersion: API_VERSION,
      manifest: item.manifest,
      // 内置角色模型根目录：插件可 junction 复用 faces/motions（同一角色参数通用）
      appModelDir: (() => {
        const candidates = [
          path.join(__dirname, 'assets', 'model'),
          path.join(__dirname, '..', 'frontend', 'assets', 'model')
        ];
        return candidates.find((p) => fs.existsSync(p)) || '';
      })(),
      host: {
        appId: 'nightcord5',
        // F-P2-22: getSettings().character 是字符串 id，(…||{}).name 恒为 undefined。
        // 优先取 characterInfo.name，否则读取当前角色 JSON 的 name，最后回退 id/默认值。
        petName: (() => {
          const s = self.getSettings() || {};
          if (s.characterInfo && s.characterInfo.name) return String(s.characterInfo.name);
          const rid = String(s.character || '').trim();
          if (!/^[A-Za-z0-9_-]{1,64}$/.test(rid)) return '宵崎奏';
          try {
            const dir = fs.existsSync(path.join(__dirname, 'backend', 'characters'))
              ? path.join(__dirname, 'backend', 'characters')
              : path.join(__dirname, '..', 'backend', 'characters');
            const cfg = JSON.parse(fs.readFileSync(path.join(dir, rid + '.json'), 'utf-8'));
            return String(cfg.name || rid);
          } catch (e) { return rid || '宵崎奏'; }
        })(),
        appVersion: app.getVersion(), platform: process.platform
      },
      log: (...a) => self.log('[' + id + ']', ...a),
      warn: (...a) => self.warn('[' + id + ']', ...a),
      settings: { get: () => JSON.parse(JSON.stringify(self.getSettings())) },
      storage: {
        get: (k, def) => (k in storage ? storage[k] : def),
        set: (k, v) => { storage[k] = v; saveStorage(); },
        delete: (k) => { delete storage[k]; saveStorage(); },
        all: () => JSON.parse(JSON.stringify(storage)),
        clear: () => { storage = {}; saveStorage(); }
      },
      pet: {
        say: (text, opts) => {
          audit('让桌宠说话', String(text).slice(0, 80));
          return self.pet.say && self.pet.say(text, opts || {});
        },
        // 正式台词：写聊天记录 + 气泡 + 配音（对标原包 api.pet.sayChat）
        sayChat: (text, opts) => {
          audit('发表正式台词', String(text).slice(0, 60));
          if (!self.pet.sayChat) return self.pet.say && self.pet.say(text, opts || {});
          return self.pet.sayChat(text, opts);
        },
        actions: () => (self.pet.actions ? self.pet.actions() : []),
        trigger: (key) => {
          audit('触发动作', String(key));
          return self.pet.trigger && self.pet.trigger(key);
        },
        openChat: () => self.pet.trigger && self.pet.trigger('chat'),
        isVisible: () => (self.pet.isVisible ? self.pet.isVisible() : true),
        getBounds: () => (self.pet.getBounds ? self.pet.getBounds() : null),
        // 角色包 API（主进程 pet 对象提供时转发给插件）
        listCharacters: () => (self.pet.listCharacters ? self.pet.listCharacters() : []),
        validateCharacter: (id) => (self.pet.validateCharacter ? self.pet.validateCharacter(id) : { ok: false, error: '当前版本不支持角色包自检' }),
        installCharacter: (srcDir, id) => {
          audit('安装角色包', String(id) + ' ← ' + String(srcDir));
          if (!self.pet.installCharacter) return { ok: false, error: '当前版本不支持角色包安装' };
          return self.pet.installCharacter(srcDir, id);
        },
        uninstallCharacter: (id) => {
          audit('卸载角色包', String(id));
          if (!self.pet.uninstallCharacter) return { ok: false, error: '当前版本不支持角色包卸载' };
          return self.pet.uninstallCharacter(id);
        },
        // 给已有角色追加换装（不新增角色条目）。
        // outfits: [{key,label,model}]，model 相对插件目录；注册后可在右键「换装」里选。
        addOutfits: (charId, outfits) => {
          audit('注册换装', String(charId) + ' ×' + (Array.isArray(outfits) ? outfits.length : 0));
          if (!Array.isArray(outfits) || !outfits.length) return { ok: false, error: '没有换装数据' };
          const list = outfits.map((o) => ({
            key: String(o.key || 'outfit'),
            label: String(o.label || o.key || '衣服'),
            model: path.resolve(item.dir, String(o.model || ''))
          })).filter((o) => o.model && fs.existsSync(o.model));
          if (!list.length) return { ok: false, error: '模型文件都不存在' };
          // 主进程收到后合并进 outfitsFor，并刷新右键菜单
          if (self.pet.registerOutfits) return self.pet.registerOutfits(id, String(charId), list);
          return { ok: false, error: '当前版本不支持注册换装' };
        },
        setOutfit: (key) => {
          audit('切换换装', String(key));
          if (self.pet.setOutfit) return self.pet.setOutfit(String(key));
          return { ok: false, error: '当前版本不支持' };
        },
        moods: [], actions: []
      },
      // 用户反馈 P0-1 / 4.3：插件角色能力（api.characters.*）。
      // 底层复用 pet 的角色包 API + 主进程的 characters:switch 通道。
      characters: {
        list: () => (self.pet.listCharacters ? self.pet.listCharacters() : []),
        switch: (id) => {
          audit('切换角色', String(id));
          return self.pet.switchCharacter
            ? self.pet.switchCharacter(id)
            : { ok: false, error: '当前版本不支持切换' };
        },
        validate: (id) => (self.pet.validateCharacter ? self.pet.validateCharacter(id) : { ok: false, error: '不支持自检' }),
        install: (dir, id) => {
          audit('安装角色包', String(id) + ' ← ' + String(dir));
          return self.pet.installCharacter ? self.pet.installCharacter(dir, id) : { ok: false, error: '不支持安装' };
        },
        unregister: (id) => {
          audit('卸载角色包', String(id));
          return self.pet.uninstallCharacter ? self.pet.uninstallCharacter(id) : { ok: false, error: '不支持卸载' };
        },
        on: (name, fn) => {
          if (name !== 'switch' || typeof fn !== 'function') return () => {};
          // 宿主切角色时会 emit('character-changed', id)，转成 api.characters.on('switch')
          return api.events.on('character-changed', (payload) => fn(payload));
        }
      },
      // 多语言：插件可注册自己的语言（字幕 + TTS 音色 + 右键菜单选项）
      // 插件直调 LLM：对标原包 api.model.ask，走后端 /api/chat，不污染对话历史。
      model: {
        ask: (text, opts) => {
          audit('调用模型', String(text).slice(0, 60));
          if (!self.pet.askModel) return Promise.reject(new Error('当前版本不支持 model.ask'));
          return self.pet.askModel(text, opts);
        }
      },
      i18n: {
        // def: { code:'ko', label:'韩语', voice:'ko-KR-SunHiNeural', prompt:'自然韩语口语' }
        registerLang: (def) => {
          audit('注册语言/音色', (def && def.code) + ' voice=' + ((def && def.voice) || ''));
          return !!(self.pet && self.pet.registerLanguage && self.pet.registerLanguage(def));
        }
      },
      menu: {
        add: (desc) => {
          const handle = { item: desc, remove: () => { entry.menuItems.delete(handle); self._rebuildMenu(); },
            update: (patch) => { Object.assign(handle.item, patch || {}); self._rebuildMenu(); } };
          entry.menuItems.add(handle);
          self._rebuildMenu();
          return handle;
        }
      },
      events: {
        on: (name, fn) => {
          const set = self._listenerSets[name];
          if (!set) return () => {};
          const wrapped = (...args) => { try { return fn(...args); } catch (e) { self.warn(id, '事件 ' + name + ' 出错', e.message); } };
          wrapped.__plugin = id;
          set.add(wrapped);
          const off = () => set.delete(wrapped);
          entry.disposers.push(off);
          return off;
        },
        once: (name, fn) => {
          const off = api.events.on(name, (...args) => { off(); return fn(...args); });
          return off;
        }
      },
      timers: {
        setTimeout: (fn, ms) => {
          // F-P2-23: 一次性定时器触发后从 entry.timers 移除，避免长期运行内存线性增长
          const t = setTimeout(() => {
            entry.timers.delete(t);
            try { fn(); } catch (e) { self.warn(id, '定时器出错', e.message); }
          }, Math.max(1, Number(ms) || 0));
          entry.timers.add(t); return t;
        },
        setInterval: (fn, ms) => {
          const t = setInterval(() => { try { fn(); } catch (e) { self.warn(id, '定时器出错', e.message); } }, Math.max(200, Number(ms) || 200));
          entry.timers.add(t); return t;
        },
        clear: (t) => { try { clearTimeout(t); clearInterval(t); } catch (e) {} entry.timers.delete(t); }
      },
      windows: {
        open: (opts) => {
          const file = path.resolve(item.dir, String(opts.file || ''));
          if (!file.startsWith(path.resolve(item.dir) + path.sep) || !fs.existsSync(file)) throw new Error('窗口文件不在插件文件夹内');
          const win = new BrowserWindow({
            width: Number(opts.width) || 720, height: Number(opts.height) || 520,
            title: String(opts.title || item.manifest.name || id),
            backgroundColor: String(opts.backgroundColor || '#ffffff'),
            webPreferences: {
              nodeIntegration: false, contextIsolation: true, preload: path.join(__dirname, 'plugin-preload.js'),
              additionalArguments: ['--plugin-id=' + encodeURIComponent(id)]
            }
          });
          win.loadFile(file);
          entry.windows.add(win);
          return win;
        },
        post: (win, channel, data) => { try { if (win && !win.isDestroyed()) win.webContents.send('plugin:' + channel, data); } catch (e) {} }
      },
      ipc: {
        handle: (channel, fn) => {
          const key = id + ':' + channel;
          self._ipcHandlers.set(key, fn);
          entry.ipc.add(key);
        }
      },
      renderer: {
        send: (data) => {
          const win = self.getWin();
          try { if (win && !win.isDestroyed()) win.webContents.send('plugin-renderer', { plugin: id, data }); } catch (e) {}
        },
        onMessage: (fn) => {
          const wrapped = (payload) => { if (payload && payload.plugin === id) { try { fn(payload.data); } catch (e) { self.warn(id, 'renderer 消息出错', e.message); } } };
          wrapped.__plugin = id;
          if (!self._rendererListeners.has(id)) self._rendererListeners.set(id, new Set());
          self._rendererListeners.get(id).add(wrapped);
          entry.disposers.push(() => { const s = self._rendererListeners.get(id); if (s) s.delete(wrapped); });
        }
      },
      openPath: (p) => { try { shell.openPath(String(p || '')); } catch (e) {} },
      onDispose: (fn) => entry.disposers.push(fn)
    };
    return api;
  }

  _rendererListeners = new Map();

  emitRenderer(data) {
    for (const set of this._rendererListeners.values()) {
      for (const fn of set) { try { fn(data); } catch (e) {} }
    }
  }

  _pushRendererScript(item) {
    const rel = item.manifest.renderer;
    if (!rel) return;
    const file = path.resolve(item.dir, String(rel));
    if (!file.startsWith(path.resolve(item.dir) + path.sep) || !fs.existsSync(file)) {
      this.warn(item.id, 'renderer 脚本不存在'); return;
    }
    const win = this.getWin();
    try {
      if (win && !win.isDestroyed()) win.webContents.send('plugin-load-renderer', { id: item.id, code: fs.readFileSync(file, 'utf-8') });
    } catch (e) {}
  }

  unloadRendererScript(id) {
    const win = this.getWin();
    try { if (win && !win.isDestroyed()) win.webContents.send('plugin-unload-renderer', { id }); } catch (e) {}
    return true;
  }

  openFolder() {
    try { fs.mkdirSync(this.userDir, { recursive: true }); } catch (e) {}
    try { shell.openPath(this.userDir); } catch (e) {}
    return this.userDir;
  }

  // 事件广播：chat:before 同步执行，插件可改 e.text / e.cancel / e.reply
  emit(name, payload) {
    const set = this._listenerSets[name];
    if (!set) return;
    for (const fn of Array.from(set)) { try { fn(payload); } catch (e) {} }
  }
}

module.exports = { PluginHost, API_VERSION };
