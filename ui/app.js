/* ============================================================
   QuickLaunch 前端逻辑
   - 数据源：window.__BOOTSTRAP__（由 AHK 在文档创建时注入 config.json / usage.json 原文）
   - 与 AHK 通信：chrome.webview.postMessage / window.chrome.webview.addEventListener
   - 直接在浏览器打开时进入「预览模式」，用内置示例数据渲染

   查询串语法（见 parseQuery）：
     >ip        命令模式：只搜 cmd / ahk / webhook / download 这类「动作」条目
     @net       只看 net 分组；term 为空 = 列出整组（就是二级菜单）
     @net>ip    分组 + 命令模式
     其它       全量搜索

   搜索（见「匹配」段）：名字/拼音全拼/拼音首字母/关键词/副标题/target/args 逐字段打分，
   档位硬边界（全等 100 > 前缀 92 > 子串 ≤83 > 跳字模糊 ≤66），再乘一个 ≤8% 的使用频率加成。

   参数态（见「运行时参数」段）：名字后打空格进入，输入全归参数；
   `↑` 历史、`→` 前缀补全、`Tab` 目录补全（目录由 AHK 读，见 fsList）。
   ============================================================ */
(function () {
  'use strict';

  const boot = window.__BOOTSTRAP__ || null;
  const HAS_BRIDGE = !!(window.chrome && window.chrome.webview);
  const scriptDir = (boot && boot.scriptDir) || '';
  /* AHK 侧是否成功开启了 WebView2 的非客户区（原生拖拽）支持 */
  const NATIVE_DRAG = !!(boot && boot.nativeDrag);

  /* 预览模式下的示例数据（仅在没有 AHK 注入时使用） */
  const DEMO_ITEMS = [
    { id: 'a', name: '记事本', subtitle: '示例数据 · 浏览器预览', icon: '📝', type: 'app', target: 'C:\\Windows\\System32\\notepad.exe', pinned: true, group: 'sys' },
    { id: 'b', name: '命令提示符', subtitle: '示例数据 · 浏览器预览', icon: '🖥', type: 'app', target: 'C:\\Windows\\System32\\cmd.exe', pinned: true, group: 'sys' },
    { id: 'c', name: '计算器', subtitle: '示例数据 · 浏览器预览', icon: '🧮', type: 'url', target: 'ms-calculator:', pinned: true, group: 'sys' },
    { id: 'd', name: '画图', subtitle: '示例数据 · 浏览器预览', icon: '🎨', type: 'app', target: 'C:\\Windows\\System32\\mspaint.exe', pinned: false, group: 'sys' },
    { id: 'e', name: '查看本机 IP', subtitle: '示例数据 · 浏览器预览', icon: '⚙', type: 'cmd', target: 'ipconfig /all', pinned: false, group: 'net' },
    { id: 'f', name: '示例请求', subtitle: '示例数据 · 预览返回假响应', icon: '🌐', type: 'webhook', target: 'https://example.com/api', method: 'GET', pinned: true, group: 'net', jsonPath: 'data.items[0]' },
    { id: 'g', name: '下载示例文件', subtitle: '示例数据 · download 类型', icon: '⬇', type: 'download', target: 'https://example.com/demo.txt', savePath: '', fileName: '', pinned: false, group: 'net' }
  ];

  const DEMO_GROUPS = [
    { id: 'sys', name: '系统' },
    { id: 'net', name: '网络' }
  ];

  /* 预览模式下 webhook 的假响应，方便不开 AHK 也能看效果 */
  const DEMO_RESPONSE = JSON.stringify({
    status: 'ok',
    data: { total: 2, items: [{ name: '示例条目', score: 98 }, { name: '另一条', score: 61 }] },
    serverTime: '2026-10-30T08:00:00Z'
  }, null, 2);

  const state = {
    all: [],
    groups: [],
    results: [],
    pinned: [],
    sel: 0,
    q: '',
    scope: 'all',
    groupId: null,
    term: '',
    iconMap: {},
    requested: new Set(),
    reqSeq: 0,
    pending: new Map(),
    result: null,
    param: null,          /* 参数态：{ item, head }，列表锁定单条 */
    noSplit: false,       /* 刚按 Esc 退出参数态，别立刻又自动进去 */
    selTouched: false,    /* 选择被 ↑↓ 主动挪过（打字会立刻清掉，见 input 事件） */
    usage: {},            /* 使用记录：id -> { n 次数, t 上次时间戳(秒), args 参数历史 } */
    index: {},            /* 搜索索引缓存：id -> [{ t 待匹配文本, w 权重, fz 是否允许模糊 }] */
    cfg: null,            /* 原始配置：定时调度那段要重新解析，所以要留一份 */
    cfgText: '',          /* config.json 的原文，给 {{@config}} 用（不是重序列化的） */
    vis: [],              /* 界面可见的条目（state.all 去掉 hidden 之后） */
    offCount: 0,          /* 配置里 enabled:false 的条目数（只用于提示，不参与搜索） */
    hidCount: 0,          /* 配置里 hidden:true 的条目数（同上，只在空列表时提示） */
    tplBad: [],           /* 模板变量写错的条目（执行时会被拒绝） */
    tplWarn: []           /* 用了 {{…}} 但没声明 params 的条目（只提醒） */
  };

  const $ = id => document.getElementById(id);
  const els = {};

  const PLACEHOLDER = '搜索应用、命令或关键词…（> 命令 · @ 分组）';

  /* ---------------------------------------------------------- 工具函数 */

  /* 协议头：http: / ms-xxx: / shell: ……（排除 C:\ 这类盘符） */
  function isProtocol(s) { return /^(?![a-z]:[\\/])[a-z][a-z0-9+.-]*:/i.test(s); }

  function isAbsPath(s) {
    return /^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('\\\\') || s.startsWith('//');
  }

  /* 纯"路径语义"的字段（workdir / icon / 已判定为路径的 target）：相对路径按脚本目录解析 */
  function absPath(p) {
    if (!p) return '';
    const s = String(p).replace(/\//g, '\\');
    if (isProtocol(s)) return s;
    if (isAbsPath(s)) return s;
    const rel = s.replace(/^[.\\]+/, '');
    return scriptDir ? (rel ? scriptDir + '\\' + rel : scriptDir) : s;
  }

  /* target 的语义取决于 type：只有"路径型"条目才拼脚本目录。
     cmd 是一整条命令行（`ipconfig /all`），url 是协议串，都不能当路径改写，
     否则会被拼成 `C:\...\ipconfig /all` 交给 cmd，报"不是内部或外部命令"。 */
  function resolveTarget(type, p) {
    const s = (p == null ? '' : String(p)).trim();
    if (!s) return '';
    if (type === 'cmd' || type === 'url' || type === 'webhook' || type === 'download' || type === 'jsonfile') return s;
    if (isProtocol(s) || isAbsPath(s)) return s;
    // folder / ahk 的 target 天然是路径，裸名也按脚本目录解析
    if (type === 'folder' || type === 'ahk') return absPath(s);
    // app：明确的相对路径（. / .. 开头或带分隔符）才拼脚本目录，
    // 裸命令名（notepad.exe / explorer）留给 PATH 解析
    if (/^\.{1,2}(?:[\\/]|$)/.test(s) || /[\\/]/.test(s)) return absPath(s);
    return s;
  }

  function fileUrl(p) {
    return 'file:///' + String(p).replace(/\\/g, '/').replace(/ /g, '%20');
  }

  function isEmoji(s) {
    return !!s && s.length <= 3 && !/[\\/:.]/.test(s);
  }

  function firstChar(name) {
    const s = (name || '?').trim();
    return s ? s.charAt(0).toUpperCase() : '?';
  }

  function hueOf(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 360;
    return h;
  }

  function tint(item) {
    const a = item.accent || `hsl(${hueOf(item.name || '')},65%,55%)`;
    return `linear-gradient(135deg, ${a}, ${a}cc)`;
  }

  const KIND_LABEL = { app: '应用', cmd: '命令', url: '链接', folder: '目录', ahk: '脚本', webhook: '请求', download: '下载', jsonfile: '文件' };

  function kindLabel(item) {
    /* webhook 直接显示请求方法，比"请求"两个字信息量大 */
    if (item.type === 'webhook') return (item.method || 'GET').toUpperCase();
    /* 本地文件用 FILE，和 HTTP 方法摆在一起时一眼分得清哪个不联网 */
    if (item.type === 'jsonfile') return 'FILE';
    return KIND_LABEL[item.type] || '应用';
  }

  /* 保存路径：空 = 交给 AHK 用系统「下载」目录；%TEMP% 这类原样传给 AHK 展开 */
  function resolveSavePath(p) {
    const s = String(p == null ? '' : p).trim();
    if (!s) return '';
    if (/^%[^%]+%/.test(s)) return s;
    return absPath(s);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  /* ---------------------------------------------------------- 查询串解析 */

  /* 纯函数：把输入框内容拆成 {scope, groupId, term}
     scope: all | cmd | group | group-cmd
     前缀留在输入框里不做删除，否则用户退格时会发现退不回去 */
  function parseQuery(q) {
    const s = q == null ? '' : String(q);
    let scope = 'all', groupId = null, term = s;

    if (s[0] === '@') {
      const m = /^@([^\s>]*)(>?)/.exec(s);
      if (m) {
        groupId = m[1] || null;
        scope = m[2] === '>' ? 'group-cmd' : 'group';
        term = s.slice(m[0].length);
      }
    } else if (s[0] === '>') {
      scope = 'cmd';
      term = s.slice(1);
    }

    term = term.replace(/^[>\s]+/, '').trim();
    if (scope === 'group' && !groupId) scope = 'all';   /* 只敲了个 @ 就当普通搜索 */
    return { scope, groupId, term };
  }

  /* 分组 id 允许前缀匹配：@n 能命中 net */
  function findGroup(pid) {
    if (!pid) return null;
    const p = String(pid).toLowerCase();
    return state.groups.find(g => g.id.toLowerCase() === p)
        || state.groups.find(g => g.id.toLowerCase().startsWith(p))
        || null;
  }

  const CMD_TYPES = { cmd: 1, ahk: 1, webhook: 1, download: 1, jsonfile: 1 };

  /* 界面可见的条目：启用、且没写 hidden。

     为什么 hidden 不像 enabled 那样在进 state.all 之前就剔掉：
     `ql run` / 定时任务走的是 window.__cli，而它按 id / 名称 / 打分去 state.all
     里找条目 —— 在 state.all 这层过滤，等于顺手把命令行和定时器一起弄坏。
     所以 hidden 只在「交互入口」这一层生效，见 sourceFor 的第三个参数。 */
  function visibleOf(list) {
    return (list || []).filter(it => !it.hidden);
  }

  /* interactive = true 时只给界面用（搜索框、置顶卡片、空格切参数态）；
     命令行与定时器不传这个参数，拿到的是完整池子，hidden 条目照样能跑。 */
  function sourceFor(scope, group, interactive) {
    /* state.vis 由 applyConfig 预先算好（每次按键都过滤一遍没必要）；
       测试夹具里没有这个字段，退回现算 */
    let list = interactive ? (state.vis || visibleOf(state.all)) : state.all;
    if (scope === 'cmd' || scope === 'group-cmd')
      list = list.filter(it => CMD_TYPES[it.type]);
    if (group && (scope === 'group' || scope === 'group-cmd'))
      list = list.filter(it => it.group === group.id);
    return list;
  }

  /* ---------------------------------------------------------- 运行时参数

     输入 `vs code src/app.js` 时，前半截是条目、后半截是本次运行的参数。
     难点在"从哪里切"：条目名自己可能带空格（"VS Code"），所以不能简单取第一个空格。
     做法是从右往左找「最长的、能唯一命中」的 head ——
       "vs code src/app.js" → head "vs code"（精确命中），tail "src/app.js"
       "ip 8.8.8.8"         → head "ip"（精确命中，再往左没有更长的候选）
  */

  /* 引号感知的 token 切分：`a "b c" d` → ['a', 'b c', 'd'] */
  function splitQuoted(s) {
    const out = [];
    let cur = '', quote = '', started = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quote) {
        if (c === quote) quote = '';
        else cur += c;
      } else if (c === '"' || c === "'") {
        quote = c;
        started = true;
      } else if (/\s/.test(c)) {
        if (started || cur) out.push(cur);
        cur = '';
        started = false;
      } else {
        cur += c;
        started = true;
      }
    }
    if (started || cur) out.push(cur);
    return out.filter(x => x !== '');
  }

  /* 谁接受运行时参数：动作型条目；webhook / download 还要显式声明 params
     （否则不知道该往 URL 模板的哪个变量里填） */
  function takesArgs(item) {
    if (!item) return false;
    if (item.type === 'app' || item.type === 'cmd' || item.type === 'ahk') return true;
    if (item.type === 'webhook' || item.type === 'download' || item.type === 'jsonfile')
      return (item.params || []).length > 0;
    return false;                       /* folder / url 不参与，避免误判 */
  }

  /* head 是否唯一确定一个条目。只认「精确」和「词边界上的唯一前缀」。
     词边界这条很关键：否则 "查看 ip" 会被「查看本机 IP」的前缀吃掉 ——
     "查看" 后面是 "本"，不算词边界，所以不分裂，正常走搜索。 */
  function uniqueMatch(head, pool) {
    const h = String(head || '').toLowerCase();
    if (!h) return null;
    const cand = (pool || []).filter(takesArgs);

    const exact = cand.filter(it =>
      (it.name || '').toLowerCase() === h || String(it.id || '').toLowerCase() === h);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return null;          /* 同名歧义：不分裂，交回普通搜索 */

    const kw = cand.filter(it => (it.keywords || []).some(k => String(k).toLowerCase() === h));
    if (kw.length === 1) return kw[0];
    if (kw.length > 1) return null;

    const pre = cand.filter(it => {
      const n = (it.name || '').toLowerCase();
      if (n === h || !n.startsWith(h)) return false;
      const next = n.charAt(h.length);
      return next === '' || /[\s\-_/(.]/.test(next);   /* "VS Code" 打 "vs " ✓ */
    });
    if (pre.length === 1) return pre[0];
    return null;
  }

  function splitArgs(raw) {
    const s = String(raw || '');
    if (!s.trim()) return null;
    const gaps = [];
    for (let i = 0; i < s.length; i++) if (/\s/.test(s[i])) gaps.push(i);

    for (let i = gaps.length - 1; i >= 0; i--) {
      const head = s.slice(0, gaps[i]);
      const tail = s.slice(gaps[i] + 1);
      const hq = parseQuery(head);
      if (!hq.term) continue;
      const pool = sourceFor(hq.scope, findGroup(hq.groupId), true);
      const item = uniqueMatch(hq.term, pool);
      if (item) return { item: item, head: head, tail: tail };
    }
    return null;
  }

  /* 空格到底是什么意思？两种意图共用这一个键：
       —— 多词搜索的分隔符（「查看 ip」要能命中「查看本机 IP」）
       —— 「给高亮的这一条填参数」（页脚也是这么写的：空格 带参数）

     靠「选择是不是用户自己挪过去的」来消歧。打字会触发 input 事件把 sel 归零、
     同时清掉这个标记，所以 selTouched 为真时用户的上一个动作一定是 ↑↓ ——
     此刻按空格的意图只可能是"给这一条填参数"。
     没挪过就交回文本判据（splitArgs），多词搜索一个字的语义都不变。

     鼠标悬停故意**不**置这个标记：窗口弹出时光标常常正压在列表上，
     一悬停就让空格变语义的话，「查看 ip」这种两段式搜索会被莫名其妙地打断。

     之前的 bug 就在这儿：空格只走文本判据（uniqueMatch("cmd") 精确命中 id 为
     cmd 的「命令提示符」），于是无论高亮停在第三行还是第四行，空格都把参数态
     钉到第一条上去。 */
  function spaceTarget(item, inParam, selTouched) {
    if (inParam || !selTouched) return null;
    return takesArgs(item) ? item : null;
  }

  /* 切范围（Tab 命中命令模式）时用：在新结果里找回原来选中的那条，找不到返回 -1 */
  function selIndexById(results, id) {
    if (!id) return -1;
    const list = results || [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) return i;
    }
    return -1;
  }

  /* 声明的参数 → 实际取值；没给又没默认值的进 missing */
  function resolveParamValues(item, values) {
    const decl = item.params || [];
    const args = {}, missing = [];
    decl.forEach(p => {
      const k = p.name;
      const v = values ? values[k] : '';
      if (v != null && v !== '') { args[k] = String(v); return; }
      if (p.default != null && p.default !== '') { args[k] = String(p.default); return; }
      args[k] = '';
      if (!p.optional) missing.push(k);
    });
    return { args: args, missing: missing };
  }

  /* 把参数区的 token 分配到声明的参数上：位置式为主，含 name= 的视为命名式 */
  function assignTokens(item, tail) {
    const decl = item.params || [];
    const tokens = splitQuoted(tail);
    const values = {};
    const byName = {};
    decl.forEach(p => { byName[String(p.name).toLowerCase()] = p.name; });

    let cursor = 0;
    let extra = 0;
    const extras = [];                    /* 多出来的（声明数量之外）原样留着，还得追加 */
    tokens.forEach(t => {
      const eq = t.indexOf('=');
      if (eq > 0) {
        const k = t.slice(0, eq).toLowerCase();
        if (byName[k]) { values[byName[k]] = t.slice(eq + 1); return; }
      }
      while (cursor < decl.length && values[decl[cursor].name] != null) cursor++;
      if (cursor < decl.length) {
        values[decl[cursor].name] = t;
        cursor++;
      } else {
        extra++;
        extras.push(t);
      }
    });
    return { values: values, extra: extra, extras: extras, tokens: tokens };
  }

  /* 模板变量的适用面：声明了 params 的条目，下面这些字段里的 {{x}} 都会被替换。
     没声明 params 的条目整条不替换，{{ }} 原样直传 —— 老配置一个字节都不变。

     刻意不含 workdir：它在 normalizeItem 里已经按"相对脚本目录"展开成绝对路径了，
     再往里塞模板只会得到 `D:\app\C:\work` 这种四不像。 */
  const TPL_FIELDS = ['target', 'args', 'query', 'headers', 'body', 'savePath', 'fileName', 'multipart'];

  /* 三种写法：{{{{ 出字面 {{，}}}} 出字面 }}，{{ name }} 才是变量。
     逃生口是给「参数本身就是模板语法」的场景留的（mustache 文件、Jinja2、
     PowerShell 脚本块），JSON 里直接写四个花括号，不用跟反斜杠搏斗。

     名字前面那个可选的 @ 是内置变量的门牌：{{@config}}。刻意用 @ 而不是普通名字，
     因为用户声明的 params 是任意 [\w.-]+，撞名只是时间问题；而 # 已经被 {{#ts}}
     那套发送前展开的动态值占了（见下），@ 两边都不碰。 */
  const TPL_RE = /\{\{\{\{|\}\}\}\}|\{\{\s*(@?[\w.-]+)\s*\}\}/g;

  /* 请求头 / 请求体里的动态值写成 {{#ts}} / {{#hmac:demo:{{#ts}}}}，由 AHK 在发送前展开
     （launcher.ahk 的 HdrExpand）。这里的 TPL_RE 只认 [\w.-] 和 @，# 不在里面，
     所以这类占位符前端从头到尾都不认 —— 既不会被替换成空串，也不会被
     templateIssues 当成"引用了没声明的变量"。 */

  /* ---------------------------------------------------------- 内置模板变量 */

  /* {{@config}}：把 config.json 全文塞进请求，用来做云端备份 / 差分合并。
        {{@config}}        JSON 字符串内容（已转义，可直接放进 JSON 字符串里）
        {{@config.raw}}    原文（多行；适合 text/plain 或当文件内容）
        {{@config.b64}}    UTF-8 → Base64（单行纯 ASCII，唯一能安全放请求头的形式）
     `.json` 是 `{{@config}}` 的别名，写全一点更好读。

     {{@fp}} 一族是设备指纹（见 ui/fingerprint.js 与 launcher.ahk 的 {{#machine}}）：
        {{@fp}}            FP1-…  浏览器侧稳定信号 + SHA-256
        {{@fp.short}}      同上，只留前两段（21 字符，给请求头用）
        {{@fp.bound}}      FPB1-… 再拌一次 AHK 生成的本机盐（没盐时等于 {{@fp}}）
        {{@fp.parts}}      明细串（排查 / 服务端做差分用） */
  const BUILTIN_HELP = '{{@config}} / {{@config.raw}} / {{@config.b64}} / {{@fp}} / {{@fp.bound}}';
  const BUILTIN_KEYS = new Set(['config', 'config.json', 'config.raw', 'config.b64'
    , 'fp', 'fp.short', 'fp.bound', 'fp.parts']);

  function isBuiltinKey(k) { return !!k && k.charCodeAt(0) === 64; }

  /* ---------------------------------------------------------- 设备指纹 */

  /* 指纹算一次就够：同一页面生命周期里硬件 / 区域设置不会变。
     真变了（改分辨率、插显示器）刷新页面即可 —— 这也是「不采 DPR、
     不采 availWidth」的另一个理由：那些东西会让人怀疑指纹坏了。 */
  let fpCache = null;

  function fpDesc() {
    if (fpCache) return fpCache;
    /* 用 globalThis 而不是 window：单测在 Node 里 eval 这段代码时没有 window。
       ui/fingerprint.js 自己把 API 挂在全局对象上，两边的对象是同一个。 */
    const G = (typeof globalThis !== 'undefined') ? globalThis : null;
    const F = G && G.QLFinger;
    if (!F) {
      /* 指纹脚本没加载（被裁掉的构建 / 老版本浏览器）：给空串，
         不要拿假数据冒充设备身份。体检那边会照常报「认不出的内置变量」。 */
      fpCache = { fp: '', short: '', bound: '', parts: '' };
      return fpCache;
    }
    const salt = (boot && boot.finger && boot.finger.salt) || '';
    /* __QL_FP_ENV__ 是给单测的注入点：Node 里没有 navigator / screen，
       靠它喂一份假环境。生产环境里这个变量不存在，describe(null) 就用真实 window。 */
    const env = (G && G.__QL_FP_ENV__) || null;
    const r = F.describe(env, salt);
    const parts = F.partsOf(r.signals);
    /* short 走「砍掉后两段」而不是 SubStr(0, 22)：段长由 hex4 决定，
       写死字符数迟早错一位（第一版就写成 22，实际是 21）。 */
    fpCache = { fp: r.fp, short: r.fp.split('-').slice(0, 3).join('-'), bound: r.bound, parts: parts };
    return fpCache;
  }

  /* JSON 字符串的内容部分（不含两侧引号）。JSON.stringify 顺带把 " \ 和所有
     控制字符转义掉，这是把多行文本塞进 JSON body 唯一可靠的办法。 */
  function jsonStr(text) {
    return JSON.stringify(text == null ? '' : String(text)).slice(1, -1);
  }

  /* TextEncoder 先切成 UTF-8 字节再 btoa：btoa 只吃 Latin-1，直接喂中文会抛
     InvalidCharacterError。分块是为了绕开 String.fromCharCode 的参数个数上限。 */
  function utf8b64(text) {
    const bytes = new TextEncoder().encode(text == null ? '' : String(text));
    let bin = '';
    const step = 0x2000;
    for (let i = 0; i < bytes.length; i += step)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    return btoa(bin);
  }

  /* 内置变量注入的正文里，`{{#` 必须躲开 AHK 的 HdrExpand —— 它在发送前会对整个
     body 跑一遍，而 config.json 里写 `"Authorization": "Bearer {{#hmac:demo:{ts}}"`
     是常事，备份里那一行会被当场换成签名 / 时间戳。这里借用 HdrExpand 自己的
     哨兵（U+E000，见 launcher.ahk）：把 `{{#` 切一刀成「哨兵 + {#」，正则不再匹配，
     AHK 收尾时再把哨兵还原成一个 `{`，字节级复原。比换成 \u0023 好在
     两种 body 形态（字符串 / 对象）都能用，且不依赖 JSON 转义。 */
  const TPL_GUARD = '\uE000';

  function guardHash(s) {
    return s.indexOf('{{#') < 0 ? s : s.split('{{#').join(TPL_GUARD + '{#');
  }

  /* 不认识的内置变量返回 null：调用方原样保留，体检那边报错拦下来。
     绝不悄悄换成空串 —— 远端收到一段空 body 比收到一段 {{@confg}} 更难查。

     rawDefault：body 写成**对象**时由调用方打开。那种 body 最后还要过一遍
     JSON.stringify，值里的 " 和换行会被它正确转义一次；这里要是再抢先转义，
     远端 JSON.parse 出来就是一串带反斜杠的文本（双重转义）。所以对象 body
     给原文，字符串 body 才给转义形。 */
  function builtinValue(k, rawDefault) {
    const name = k.slice(1);                 /* '@config.raw' → 'config.raw' */
    if (!BUILTIN_KEYS.has(name)) return null;
    /* 指纹不走 guardHash：它的字符集只有 [0-9a-zA-Z-] 和 "=,|."，
       不可能凑出 {{#，套一层哨兵反而把可读性弄没了 */
    if (name === 'fp' || name.indexOf('fp.') === 0) {
      const f = fpDesc();
      if (name === 'fp.parts') return f.parts;
      if (name === 'fp.bound') return f.bound;
      if (name === 'fp.short') return f.short;
      return f.fp;
    }
    const text = state.cfgText || '';
    if (name === 'config.b64') return utf8b64(text);
    if (name === 'config.raw' || (name === 'config' && rawDefault)) return guardHash(text);
    return guardHash(jsonStr(text));
  }

  /* 这个条目有没有用到内置变量。没有就一个字节都不动（见 applyParams）。 */
  function hasBuiltin(v) {
    if (typeof v === 'string') return /\{\{\s*@/.test(v);
    if (Array.isArray(v)) return v.some(hasBuiltin);
    if (v && typeof v === 'object') return Object.keys(v).some(k => hasBuiltin(v[k]));
    return false;
  }

  /* body 是对象还是现成的字符串。对象的正文最后还要 JSON.stringify 一次，
     内置变量在这里要按原文给（见 builtinValue 的 rawDefault）。 */
  function isObjBody(b) { return b != null && typeof b === 'object'; }

  /* 内置变量写错的清单。比 tplVars 的正则宽一点（@ 后面认到 }} 为止），
     这样 {{@config:json}} / {{@confg}} 这类「形似但不合法」的也能逮住 ——
     否则它们会被 TPL_RE 漏掉，原样发出去，远端只看到一段占位符。 */
  function builtinIssues(srcs) {
    const out = new Set();
    const scan = (v) => {
      if (typeof v === 'string') {
        /* 先把逃生口挖掉，免得 "{{{{@config}}}}" 被当成引用 */
        const s = v.replace(/\{\{\{\{|\}\}\}\}/g, '');
        const re = /\{\{\s*(@[^{}]*?)\s*\}\}/g;
        let m;
        while ((m = re.exec(s))) {
          if (!BUILTIN_KEYS.has(m[1].slice(1)))
            out.add('{{' + m[1] + '}} 不认识（可用 ' + BUILTIN_HELP + '）');
        }
        return;
      }
      if (Array.isArray(v)) { v.forEach(scan); return; }
      if (v && typeof v === 'object') Object.keys(v).forEach(k => scan(v[k]));
    };
    (Array.isArray(srcs) ? srcs : [srcs]).forEach(scan);
    return Array.from(out);
  }

  function fillTemplate(v, args, opts) {
    if (typeof v === 'string')
      return v.replace(TPL_RE, (m, k, off, whole) => {
        const builtin = isBuiltinKey(k);
        /* keepUnknown：没声明 params 的条目只换内置变量，其余 {{…}} 连逃生口
           （{{{{ / }}}}）都原样留着 —— 它们在这些条目上的语义是字面量。 */
        if (opts && opts.keepUnknown && !builtin) return m;
        if (m === '{{{{') return '{{';
        if (m === '}}}}') return '}}';
        let val;
        if (builtin) {
          val = builtinValue(k, opts && opts.rawDefault);
          if (val === null) return m;        /* 拼错的留给 tplErr 拦，不静默变空 */
        } else {
          val = args[k] == null ? '' : String(args[k]);
        }
        if (!opts || !opts.quote || !/\s/.test(val)) return val;
        /* app / ahk 的 args 是拼成一整条命令的，值里有空格就必须自己补引号，
           否则 "C:\my dir\a.txt" 会被拆成两个参数。
           只给「独占一个位置」的变量补：--dir={{d}} 和 "{{d}}" 都已经有结构了，
           再套一层反而改坏用户写好的参数。 */
        const b = off > 0 ? whole[off - 1] : '';
        const a = whole[off + m.length] || '';
        const alone = (!b || /\s/.test(b)) && (!a || /\s/.test(a));
        return alone ? '"' + val + '"' : val;
      });
    if (Array.isArray(v)) return v.map(x => fillTemplate(x, args, opts));
    if (v && typeof v === 'object') {
      const o = {};
      Object.keys(v).forEach(k => { o[k] = fillTemplate(v[k], args, opts); });
      return o;
    }
    return v;
  }

  /* 扫出模板里真的用到了哪些变量（去重）。转义写法不算，query 只看值不看键。
     内置变量（{{@config}}）不算参数，不进这个集合 —— 它不该影响
     「被模板消耗掉的参数不再追加」和「有没有缺必填参数」这两条判断。 */
  function tplVars(srcs) {
    const out = new Set();
    const scan = (v) => {
      if (typeof v === 'string') {
        const re = new RegExp(TPL_RE.source, 'g');
        let m;
        while ((m = re.exec(v))) {
          if (m[1] && !isBuiltinKey(m[1])) out.add(m[1]);
        }
        return;
      }
      if (Array.isArray(v)) { v.forEach(scan); return; }
      if (v && typeof v === 'object') Object.keys(v).forEach(k => scan(v[k]));
    };
    (Array.isArray(srcs) ? srcs : [srcs]).forEach(scan);
    return out;
  }

  /* 模板体检：载入配置时跑一次，问题挂在条目上。
       err  —— 声明了 params，却引用了没声明的变量（执行时会被拒绝）
       warn —— 没声明 params，却出现了 {{x}}（可能忘了写 params；
               也可能它本来就是给别的工具用的字面量，所以只提示不拦） */
  function templateIssues(item) {
    const decl = item.params || [];
    const srcs = TPL_FIELDS.map(f => item[f]);
    const vars = tplVars(srcs);
    /* multipart 写坏了也要报 —— 它不会让 templateIssues 自己发现问题，
       但「静默退化成普通 body」比报错难查得多 */
    const pre = (item.mpErr ? [item.mpErr] : [])
      .concat(item.resolveErr ? [item.resolveErr] : [])
      .concat(builtinIssues(srcs));
    if (!decl.length) return { err: pre, warn: Array.from(vars) };

    const known = new Set(decl.map(p => p.name));
    const err = [];
    vars.forEach(k => {
      if (known.has(k)) return;
      /* 大小写敏感，但拼错大小写是手写配置最常见的一种，直接给提示 */
      const near = decl.map(p => p.name).find(n => n.toLowerCase() === k.toLowerCase());
      err.push('{{' + k + '}} 没有在 params 里声明' + (near ? '（是不是想写 ' + near + '？）' : ''));
    });
    return { err: pre.concat(err), warn: [] };
  }

  /* query 里"纯模板且替换为空"的键直接丢掉，避免拼出 ?lang= 这种空参 */
  function fillQuery(q, args, opts) {
    if (Array.isArray(q)) return q.map(x => fillTemplate(x, args, opts)).filter(x => x !== '');
    if (q && typeof q === 'object') {
      const o = {};
      Object.keys(q).forEach(k => {
        const src = q[k];
        const v = fillTemplate(src, args, opts);
        if (v === '' && typeof src === 'string' && /^\s*\{\{[\w.-]+\}\}\s*$/.test(src)) return;
        o[k] = v;
      });
      return o;
    }
    return q;
  }

  /* 含空白的 token 补回引号：splitQuoted 把引号剥掉了，拼回 cmd 原文时得还原，
     否则 "a b" 会变成两个参数 */
  function joinTokens(toks) {
    return toks.map(t => (/\s/.test(t) ? '"' + t + '"' : t)).join(' ');
  }

  /* 按声明把运行时参数灌进条目，返回「本次执行专用」的副本。
        item     —— 填好模板的副本（target/args/workdir/query/… 都替换过）
        missing  —— 还缺的必填参数（非网络类型只算模板真的用到的）
        argv     —— 需要追加到末尾的 token（app / ahk 逐项加引号）
        argvRaw  —— 同一批 token 的 cmd 原文（引号、重定向交给 cmd 解析）
        used     —— 模板里点名过的参数名，这些不再追加

     preset 是「按名字给值」的旁路（回调的 params 用）：它绕过文本切分，
     所以值里有空格、有引号都不会被拆坏 —— 文本形式表达不了的东西靠它。 */
  function applyParams(item, raw, preset) {
    const decl = item.params || [];
    const text = raw == null ? '' : String(raw);
    /* jsonfile 也算：路径就是这个功能的主体，必填项缺了必须拦下来，
       不能像 cmd 那样"缺了照样跑" */
    const isNet = item.type === 'webhook' || item.type === 'download' || item.type === 'jsonfile';

    /* 没声明 params：整条不参与替换，参数照旧原样追加。
       这是「老配置零影响」的兜底 —— 也是 {{ }} 在这些条目上的语义：字面量。

       唯一例外是内置变量 {{@config}}：它是"环境"而不是"参数"，不该逼着用户
       为了备份凭空加一条用不上的 params 声明。所以配置里真的出现了 {{@ 才做
       副本，只换内置的那几个；一个都没有就原样返回（下面那条 w.item === cmd
       的用例就是钉这个的）。 */
    if (!decl.length) {
      const usesBuiltin = TPL_FIELDS.some(f => hasBuiltin(item[f]));
      let out = item;
      if (usesBuiltin) {
        const o = { keepUnknown: true };
        const ob = { keepUnknown: true, rawDefault: isObjBody(item.body) };
        out = Object.assign({}, item, {
          target: fillTemplate(item.target, {}, o),
          args: fillTemplate(item.args, {}, o),
          query: fillQuery(item.query, {}, o),
          headers: fillTemplate(item.headers, {}, o),
          body: fillTemplate(item.body, {}, ob),
          savePath: fillTemplate(item.savePath, {}, o),
          fileName: fillTemplate(item.fileName, {}, o),
          multipart: fillTemplate(item.multipart, {}, o)
        });
      }
      return {
        item: out, missing: [], args: {},
        argv: splitQuoted(text), argvRaw: text.trim(), used: new Set()
      };
    }

    const asg = assignTokens(item, text);
    const values = Object.assign({}, asg.values);
    if (preset) {
      Object.keys(preset).forEach(k => {
        if (preset[k] != null) values[k] = String(preset[k]);
      });
    }
    const r = resolveParamValues(item, values);
    const used = tplVars(TPL_FIELDS.map(f => item[f]));

    const filled = Object.assign({}, item, {
      target: fillTemplate(item.target, r.args),
      /* app / ahk 的 args 是整条命令里的一段，含空格的取值要补引号；
         cmd 的 args 是「原文交给 cmd」，补了引号 echo 会把引号一起打出来 */
      args: fillTemplate(item.args, r.args,
        (item.type === 'app' || item.type === 'ahk') ? { quote: true } : null),
      query: fillQuery(item.query, r.args),
      headers: fillTemplate(item.headers, r.args),
      /* 对象 body 的正文还会被 JSON.stringify 转义一次，内置变量按原文给 */
      body: fillTemplate(item.body, r.args, isObjBody(item.body) ? { rawDefault: true } : null),
      /* download 的保存位置也能模板化：「下载 {{name}}」直接把远端文件名当本地文件名 */
      savePath: fillTemplate(item.savePath, r.args),
      fileName: fillTemplate(item.fileName, r.args),
      /* multipart 里的 path / fields 值同样能引用参数 —— 这是「拖一个文件去上传」
         那条路的关键：{"path": "{{file}}"} 让用户每次自己选文件 */
      multipart: fillTemplate(item.multipart, r.args)
    });

    /* 被模板点名的参数已经落到该落的位置了，不再往末尾重复追加一次；
       没被点名的照旧按声明顺序追加 —— 所以「声明了 params 但一个模板都不用」
       的配置，表现和以前一模一样。超出声明数量的多余 token 也照旧追加。 */
    const argv = [];
    decl.forEach(p => {
      if (used.has(p.name)) return;
      const v = r.args[p.name];
      if (v !== '' && v != null) argv.push(v);
    });
    asg.extras.forEach(t => argv.push(t));

    /* 非网络类型以前不校验必填（参数只是追加，缺了也能跑）。现在有了模板，
       缺的正好是模板要用的那个变量就得拦下来，否则会静默替换成空串。 */
    const missing = isNet ? r.missing : r.missing.filter(k => used.has(k));

    return {
      item: filled, missing: missing, args: r.args,
      argv: argv, argvRaw: joinTokens(argv), used: used
    };
  }

  /* ---------------------------------------------------------- 使用记录

     统一记在一份 usage.json 里（由 AHK 落盘，跟着脚本目录走）：
       { "notepad": { "n": 12, "t": 1761830000, "args": ["a.txt", "b.txt"] } }
       n = 启动次数，t = 上次使用时间（秒），args = 最近 5 次参数原文。

     为什么不只用 localStorage：WebView2 的 profile 在 .webview2 目录里，
     清一次缓存或换台机器就没了；写成脚本旁边的 JSON 能跟 config.json 一起备份，
     也方便用户自己看/改。用浏览器直接打开（没有桥接）时才退回 localStorage。 */

  const USAGE_KEY = 'ql.usage';
  const LEGACY_HIST_KEY = 'ql.args';
  let saveTimer = 0;

  function usageRec(id) {
    const u = state.usage[id];
    return (u && typeof u === 'object') ? u : null;
  }

  function usageCount(id) {
    const u = usageRec(id);
    return u ? (Number(u.n) || 0) : 0;
  }

  function historyOf(id) {
    const u = usageRec(id);
    return (u && Array.isArray(u.args)) ? u.args : [];
  }

  function pushHistory(id, tail) {
    const s = String(tail || '').trim();
    if (!s) return;
    const u = state.usage[id] || (state.usage[id] = { n: 0, t: 0, args: [] });
    const list = (Array.isArray(u.args) ? u.args : []).filter(x => x !== s);
    list.unshift(s);
    u.args = list.slice(0, 5);
    saveUsage();
  }

  function bumpUsage(item) {
    if (!item || !item.id) return;
    const u = state.usage[item.id] || (state.usage[item.id] = { n: 0, t: 0, args: [] });
    u.n = (Number(u.n) || 0) + 1;
    u.t = Math.floor(Date.now() / 1000);
    saveUsage();
  }

  /* 频率 → 加成百分比。次数越多越高，长期不用会慢慢沉下去（约两周减半）。
     上限压到 8%：分数档位是 100/92/≤83/≤66，8% 只够在同一档里排序，
     不足以让「前缀命中 92」翻过「名字全等 100」，等级感不会被使用习惯冲垮。 */
  function usageBoost(id) {
    const n = usageCount(id);
    if (n <= 0) return 0;
    const u = usageRec(id);
    const t = Number(u && u.t) || 0;
    const days = t ? Math.max(0, Date.now() / 1000 - t) / 86400 : 0;
    const decay = 1 / (1 + Math.log2(1 + days / 7));
    return Math.min(8, Math.log2(1 + n) * 2.2) * decay;
  }

  function saveUsage() {
    const text = JSON.stringify(state.usage);
    try { localStorage.setItem(USAGE_KEY, text); } catch (e) {}
    if (!HAS_BRIDGE) return;                 /* 预览模式没有接收方，别弹 toast */
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => post({ type: 'usage-save', json: text }), 400);
  }

  function loadUsage() {
    let u = {};
    const fromBoot = boot && boot.usage;
    if (fromBoot && typeof fromBoot === 'object') {
      u = fromBoot;
    } else {
      try {
        const raw = localStorage.getItem(USAGE_KEY);
        if (raw) {
          const o = JSON.parse(raw);
          if (o && typeof o === 'object') u = o;
        }
      } catch (e) {}
    }

    /* 老版本把参数历史单独存在 ql.args，搬进来后删掉，免得两处打架 */
    try {
      const old = localStorage.getItem(LEGACY_HIST_KEY);
      if (old) {
        const o = JSON.parse(old) || {};
        Object.keys(o).forEach(id => {
          const rec = u[id] || (u[id] = { n: 0, t: 0, args: [] });
          const merged = (Array.isArray(rec.args) ? rec.args : []).slice();
          (Array.isArray(o[id]) ? o[id] : []).forEach(x => {
            if (merged.indexOf(x) < 0) merged.push(x);
          });
          rec.args = merged.slice(0, 5);
        });
        localStorage.removeItem(LEGACY_HIST_KEY);
      }
    } catch (e) {}

    return u;
  }

  /* ---------------------------------------------------------- 桥接 */

  function post(msg) {
    if (HAS_BRIDGE) {
      window.chrome.webview.postMessage(msg);
    } else {
      toast('预览模式：未连接到 AHK（' + (msg.type || '') + '）');
    }
  }

  let toastTimer = 0;
  function toast(text, ms) {
    const el = els.toast;
    if (!el) return;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms || 2000);
  }

  /* ---------------------------------------------------------- 数据 */

  /* multipart 归一化。三种写法都认：
       "multipart": { "fields": {…}, "files": [{ "field": "f", "path": "…" }] }
       "multipart": [{ "field": "f", "path": "…" }]        ← 只传文件时的简写
       "multipart": { "field": "f", "path": "…" }          ← 只传一个文件时的简化
     返回 null 表示"没配这功能"（而不是空对象）—— 后面到处就地判 null 比判空数组清楚。

     字段说明：field = 表单字段名（默认 file）；path = 本地路径（支持 {{参数}} 模板）；
     filename = 上传后显示的名字（默认取磁盘上的文件名）；type = MIME（默认按扩展名猜）。 */
  function normalizeMultipart(mp) {
    if (!mp) return null;

    let arr;
    if (Array.isArray(mp)) arr = mp;
    else if (Array.isArray(mp.files)) arr = mp.files;
    else if (mp.path || mp.file) arr = [mp];         /* 单文件简化写法 */
    else arr = [];

    const files = arr.filter(f => f && (f.path || f.file)).map(f => ({
      field: String(f.field || 'file'),
      path: String(f.path || f.file || ''),
      filename: String(f.filename || '').trim(),
      type: String(f.type || '').trim()
    }));

    const src = (!Array.isArray(mp) && mp.fields && typeof mp.fields === 'object') ? mp.fields : {};
    const fields = {};
    Object.keys(src).forEach(k => {
      if (src[k] == null) return;
      fields[k] = String(src[k]);
    });

    if (!files.length && !Object.keys(fields).length) return null;
    return { files: files, fields: fields };
  }

  /* 域名解析指向（类似 curl --resolve / CURLOPT_RESOLVE）：把三种配置写法统一成
     "host:port:地址"（IPv6 地址带方括号），交给 AHK 写进 r.txt 并设置 CURLOPT_RESOLVE。
       · 对象：{ "api.example.com": "127.0.0.1", "api.example.com:8443": "10.0.0.5" }
       · 数组：["api.example.com:443:127.0.0.1", ...]
       · 字符串："api.example.com:443:127.0.0.1"
     端口省略时按 target 的协议补 80 / 443；只接受 IP 字面量（Windows 版 libcurl 的
     CURLOPT_RESOLVE 要的是数值地址）。返回 { list, err }，err 非空时由 templateIssues 拦下。 */
  function parseResolve(raw, target) {
    if (raw == null || raw === '') return { list: [], err: '' };
    const errs = [];
    const list = [];
    const byKey = {};
    const mScheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(String(target || '').trim());
    const scheme = mScheme ? mScheme[1].toLowerCase() : '';
    const defPort = scheme === 'https' ? 443 : (scheme === 'http' ? 80 : 0);
    const isV4 = s => {
      const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
      return !!m && m.slice(1).every(x => Number(x) <= 255);
    };
    const isV6 = s => {
      const core = String(s).replace(/%.*$/, '');
      return core.includes(':') && /^[0-9a-fA-F:.]+$/.test(core) && core.split('::').length <= 2;
    };
    const add = (label, host, port, addr) => {
      const h = String(host == null ? '' : host).trim().toLowerCase();
      let p = String(port == null ? '' : port).trim();
      const a = String(addr == null ? '' : addr).trim().replace(/^\[/, '').replace(/\]$/, '');
      if (!h || /[\s/?#@:\[\]]/.test(h)) { errs.push(label + '：主机名不合法（' + h + '）'); return; }
      if (p === '') {
        if (!defPort) { errs.push(label + '：没写端口，且 target 不是 http(s) 地址，补不出默认端口'); return; }
        p = String(defPort);
      }
      if (!/^\d+$/.test(p) || Number(p) < 1 || Number(p) > 65535) { errs.push(label + '：端口不合法（' + p + '）'); return; }
      if (!isV4(a) && !isV6(a)) { errs.push(label + '：地址不是 IPv4 / IPv6 字面量（' + a + '）'); return; }
      const shown = isV6(a) ? '[' + a + ']' : a;
      const line = h + ':' + Number(p) + ':' + shown;
      const key = h + ':' + Number(p);
      if (byKey[key] && byKey[key] !== line) {
        errs.push(label + '：同一个 ' + key + ' 写了多个地址（' + byKey[key].split(':').pop() + ' / ' + shown + '）');
        return;
      }
      if (!byKey[key]) { byKey[key] = line; list.push(line); }
    };
    const parseLine = s => {
      const t = String(s).trim();
      if (!t) return;
      const p1 = t.indexOf(':');
      const rest = p1 > 0 ? t.slice(p1 + 1) : '';
      const p2 = rest.indexOf(':');
      if (p1 < 1 || p2 < 1) { errs.push('resolve 条目格式不对（' + t + '），应为 host:port:地址'); return; }
      add('resolve「' + t + '」', t.slice(0, p1), rest.slice(0, p2), rest.slice(p2 + 1));
    };
    if (Array.isArray(raw)) {
      raw.forEach(x => { if (x != null) parseLine(x); });
    } else if (typeof raw === 'object') {
      Object.keys(raw).forEach(k => {
        const key = String(k).trim();
        const ci = key.indexOf(':');
        const v = raw[k];
        if (typeof v !== 'string') { errs.push('resolve「' + key + '」：地址必须是字符串'); return; }
        if (ci >= 0) add('resolve「' + key + '」', key.slice(0, ci), key.slice(ci + 1), v);
        else add('resolve「' + key + '」', key, '', v);
      });
    } else if (typeof raw === 'string') {
      parseLine(raw);
    } else {
      errs.push('resolve 必须是对象 / 字符串数组 / 字符串');
    }
    if (errs.length) return { list: [], err: errs.join('；') };
    return { list: list, err: '' };
  }

  function normalizeItem(raw, i) {
    const it = raw || {};
    const type = it.type || 'app';
    /* multipart 写了但一个能用的文件都没有 —— 这种最容易悄悄失效：
       配置里明明有这一段，跑起来却按普通 body 发出去，一声不响 */
    const mp = normalizeMultipart(it.multipart);
    const rsv = parseResolve(it.resolve, it.target);
    return {
      id: it.id || ('item-' + i),
      name: it.name || '未命名',
      subtitle: it.subtitle || it.desc || '',
      keywords: Array.isArray(it.keywords) ? it.keywords : [],
      icon: it.icon || '',
      type: type,
      target: resolveTarget(type, it.target),
      args: it.args || '',
      workdir: absPath(it.workdir || '') || scriptDir,
      pinned: it.pinned === true,
      /* 临时停用：写 "enabled": false 就不进候选。只有布尔 false 才算停用，
         漏写 / 写成别的值一律当启用（老配置里根本没有这个字段） */
      enabled: it.enabled !== false,
      /* 只在界面里藏起来（搜索、置顶卡片都不出现），`ql` 与定时任务照旧能调。
         和 enabled 相反：只有布尔 true 才算隐藏 —— 写成 "true" / 1 / "false"
         一律当没写，免得手滑把一条常用条目藏没了却找不到原因 */
      hidden: it.hidden === true,
      accent: it.accent || '',
      group: it.group ? String(it.group) : '',
      /* webhook 专用 */
      method: (it.method || 'GET').toUpperCase(),
      headers: it.headers || null,
      query: it.query || null,
      body: it.body,
      timeout: Number(it.timeout) > 0 ? Math.min(Number(it.timeout), 120) : 15,
      jsonPath: it.jsonPath || it.jsonpath || '',
      /* 绑定源 IP：空 = 走 WinHttp（缺省，删掉 DLL 也能用）；填了 = 走 libcurl 通道。
         只接受 IP 字面量（Windows 上的 libcurl 不支持网卡名），非法值的报错由 AHK 给。 */
      bindIp: String(it.bindIp ?? it.bindip ?? '').trim(),
      /* 域名解析指向（类似 curl --resolve）：条目统一成 host:port:地址；空 = 照旧 WinHttp */
      resolve: rsv.list,
      resolveErr: rsv.err,
      /* multipart 文件上传（等价 curl -F）。有它就整个走 multipart，body 不参与。
         这里的 path 也会过一遍模板替换，所以 "path": "{{file}}" 能配合 params 用。 */
      multipart: mp,
      mpErr: (it.multipart && !mp) ? 'multipart 里没有可用的文件（files 每项至少要有 path）' : '',
      /* download 专用（本质是 webhook 的变种，只是把响应写成文件） */
      savePath: resolveSavePath(it.savePath || it.savepath || ''),
      fileName: String(it.fileName || it.filename || '').trim(),
      onExists: String(it.onExists || '').toLowerCase() === 'overwrite' ? 'overwrite' : 'skip',
      backup: it.backup !== false,          /* 覆盖时默认留一份 .bak */
      reload: it.reload === true,           /* 下载完自动重载配置（拉取 config.json 用） */
      /* 运行时参数声明（webhook 的模板变量，app/cmd 可省略） */
      params: Array.isArray(it.params) ? it.params.filter(p => p && p.name).map(p => ({
        name: String(p.name),
        label: p.label || '',
        placeholder: p.placeholder || '',
        default: p.default == null ? '' : String(p.default),
        optional: p.optional === true && p.required !== true,
        /* 可选：path / dir / file —— 声明后 Tab 一定按目录补全，webhook 参数也能用 */
        type: p.type ? String(p.type) : ''
      })) : []
    };
  }

  function applyConfig(cfg) {
    /* {{@config}} 要的是「磁盘上的原文」：AHK 注入的和「拉取在线配置后重载」
       送进来的都是原文字符串，直接留一份就对。只有预览 / 测试这种拿到对象
       的情况才退化成重新序列化（缩进 2 空格，和仓库里的文件一致）。 */
    state.cfgText = typeof cfg === 'string' ? cfg
      : (cfg && typeof cfg === 'object' ? JSON.stringify(cfg, null, 2) : '');
    if (typeof cfg === 'string') {
      try { cfg = JSON.parse(cfg); } catch (e) { cfg = { items: [] }; }
    }
    /* 定时调度要从原始配置里取 schedules；老式的顶层数组没有这段，就当没配 */
    state.cfg = (cfg && !Array.isArray(cfg) && typeof cfg === 'object') ? cfg : null;
    const items = cfg && (Array.isArray(cfg) ? cfg : cfg.items);
    /* 停用的条目在「进 state.all 之前」就剔掉：搜索、分组、置顶、命令行
       （ql list / ql run）全都读 state.all，一处过滤等于处处生效，不用在
       每个入口各写一遍。归一化在前、过滤在后 —— id 缺省值是按原始下标生成的，
       先过滤会让后面条目的 id 悄悄变样。 */
    /* 模板体检放在归一化之后 —— 要拿到归一化后的 params 才能判断哪个变量是拼错的。
       这里只挂标记，执行时（launch）再拦：不把条目藏起来，否则用户对着配置
       找半天也看不出「为什么它不见了」。 */
    const norm = (arr) => arr.map((raw, i) => {
      const it = normalizeItem(raw, i);
      const t = templateIssues(it);
      it.tplErr = t.err;
      it.tplWarn = t.warn;
      if (t.err.length) console.warn('[QuickLaunch] ' + it.id + '：' + t.err.join('；'));
      return it;
    });
    const on = (arr) => arr.filter(it => it.enabled);
    if (!items) {
      state.groups = DEMO_GROUPS;
      state.all = on(norm(DEMO_ITEMS));
    } else {
      state.groups = (cfg && Array.isArray(cfg.groups) ? cfg.groups : [])
        .filter(g => g && g.id)
        .map(g => ({ id: String(g.id), name: String(g.name || g.id) }));
      state.all = on(norm(items));
    }
    state.offCount = items ? items.length - state.all.length : 0;
    /* hidden 不在这里剔：命令行和定时器要读 state.all（见 visibleOf 的注释），
       只把"界面能看见的那批"单独存一份，交互路径统一用它 */
    state.vis = visibleOf(state.all);
    state.hidCount = state.all.length - state.vis.length;
    /* 模板写错的条目（启用中的）：重载时汇总提示一声，执行时还会逐个拦 */
    state.tplBad = state.all.filter(x => x.tplErr.length);
    /* 有 {{x}} 但没声明 params：不拦，只提醒 —— 也可能它就是给别的工具用的字面量 */
    state.tplWarn = state.all.filter(x => x.tplWarn.length);

    /* 常用卡片也是交互入口：hidden 条目就算写了 pinned 也不上卡片，
       否则"藏起来"就白藏了。没配 pinned 时的前 5 条同理，只能从可见的里挑。 */
    state.pinned = state.vis.filter(x => x.pinned);
    if (!state.pinned.length) state.pinned = state.vis.slice(0, 5);
    state.sel = 0;
    state.param = null;
    state.noSplit = false;
    state.histIdx = null;
    if (els.subjChip) els.subjChip.hidden = true;
    if (els.q) els.q.placeholder = PLACEHOLDER;
    state.requested.clear();
    state.iconMap = {};
    state.index = {};                     /* 条目内容可能变了，拼音索引一起作废 */
    state.result = null;
    state.pending.clear();
    if (els.result) els.result.hidden = true;

    render();
    postSchedules();          /* 配置换了，排程表整张重装 */
  }

  /* ---------------------------------------------------------- 定时调度

     配置在 config.json 的 schedules 里（顶层，和 items / groups 平级）。
     这里只做「校验 + 规范化」，逐条上报给 AHK —— 排程和触发由 AHK 的
     原生定时器负责：窗口平时是藏着的，Chromium 对隐藏页面的 setTimeout
     会做后台节流，靠页面自己计时根本不准。

     规范化后的每条任务是"扁平字段"，AHK 用现有的 JsonStr / JsonNum 就能取，
     不用为它写一套嵌套 JSON 解析：
       { id, q, args, first, runOnStart, mode:'at'|'every',
         days:'1,2,3', times:'093000,180000', every:秒 }
     写错的条目不在页面里报错（多半是无人值守时才发现），而是带上 err 一起
     报给 AHK，由它写进 sched.log —— 那条被跳过，不影响别的任务。
     ---------------------------------------------------------- */

  const DAY_MAP = {
    sun: 0, sunday: 0, 周日: 0, 周天: 0, 日: 0,
    mon: 1, monday: 1, 周一: 1, 一: 1,
    tue: 2, tuesday: 2, 周二: 2, 二: 2,
    wed: 3, wednesday: 3, 周三: 3, 三: 3,
    thu: 4, thursday: 4, 周四: 4, 四: 4,
    fri: 5, friday: 5, 周五: 5, 五: 5,
    sat: 6, saturday: 6, 周六: 6, 六: 6
  };

  /* 星期 → "0,1,2,3,4,5,6" 这种逗号串（0 = 周日，跟 AHK 的 WDay 对齐）。
     写法不对返回 null，由调用方决定怎么报错。 */
  function parseDays(v) {
    if (v == null || v === '') return '0,1,2,3,4,5,6';
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (s === '*' || s === 'daily' || s === '每天' || s === 'all') return '0,1,2,3,4,5,6';
      if (s === 'weekdays' || s === 'workday' || s === '工作日') return '1,2,3,4,5';
      if (s === 'weekend' || s === '周末') return '0,6';
      if (!(s in DAY_MAP)) return null;
      return String(DAY_MAP[s]);
    }
    if (!Array.isArray(v) || !v.length) return null;
    const set = [];
    v.forEach(x => {
      const k = typeof x === 'number' ? x : DAY_MAP[String(x).trim().toLowerCase()];
      if (k == null || k < 0 || k > 6 || set.indexOf(k) >= 0) return;
      set.push(k);
    });
    if (!set.length) return null;
    return set.sort().join(',');
  }

  /* 时刻 → "HHMMSS,HHMMSS"（数组表示一天跑多次）。支持 "9:30" / "09:30:15" */
  function parseAt(v) {
    const arr = Array.isArray(v) ? v : [v];
    const out = [];
    for (let i = 0; i < arr.length; i++) {
      const m = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(String(arr[i] == null ? '' : arr[i]).trim());
      if (!m) return null;
      const h = +m[1], mi = +m[2], se = m[3] == null ? 0 : +m[3];
      if (h > 23 || mi > 59 || se > 59) return null;
      const t = ('0' + h).slice(-2) + ('0' + mi).slice(-2) + ('0' + se).slice(-2);
      if (out.indexOf(t) < 0) out.push(t);
    }
    return out.length ? out.sort().join(',') : null;
  }

  /* 间隔 → 秒。写数字按秒算；带单位时支持 s/m/h（也认秒/分/小时）。
     下限 30 秒：再小没意义，还容易把一个手滑的 "0m" 变成狂刷。 */
  function parseEvery(v) {
    let sec = NaN;
    if (typeof v === 'number') {
      sec = v;
    } else {
      const m = /^(\d+(?:\.\d+)?)\s*(s|m|h|秒|分|分钟|小时)?$/i.exec(String(v == null ? '' : v).trim());
      if (!m) return null;
      const n = parseFloat(m[1]);
      const u = (m[2] || 's').toLowerCase();
      sec = u === 'h' || u === '小时' ? n * 3600
        : u === 'm' || u === '分' || u === '分钟' ? n * 60
          : n;
    }
    if (!isFinite(sec)) return null;
    sec = Math.round(sec);
    if (sec < 30 || sec > 2592000) return null;      /* 30 秒 ~ 30 天 */
    return sec;
  }

  /* 把 config.schedules 变成一组可执行的任务；写错的条目保留 id + err，
     好让 AHK 在日志里说清楚是哪一条、错在哪。 */
  function normalizeSchedules(cfg) {
    const out = [];
    const list = cfg && Array.isArray(cfg.schedules) ? cfg.schedules : [];
    list.forEach((raw, i) => {
      const s = (raw && typeof raw === 'object') ? raw : {};
      const run = String(s.run == null ? '' : s.run).trim();
      const title = String(s.id || run || ('#' + (i + 1))).trim();
      if (s.enabled === false) return;               /* 显式停用：不装，也不报错 */
      if (!run) { out.push({ id: title, err: '缺少 run（要执行的条目）' }); return; }

      const hasAt = s.at != null && String(s.at).trim() !== '';
      const hasEvery = s.every != null && String(s.every).trim() !== '';
      if (hasAt === hasEvery) {
        out.push({ id: title, err: hasAt ? 'at 与 every 只能写一个' : 'at 与 every 至少要写一个' });
        return;
      }

      const first = s.first === false ? 0 : 1;
      /* 启动就跑一次。写 true 才生效（"1"、1 之类不认，免得误读成数字开关）；
         不写 = 不跑，老配置行为不变 */
      const runOnStart = s.runOnStart === true ? 1 : 0;
      const args = s.args == null ? '' : String(s.args);

      if (hasEvery) {
        if (s.days != null) { out.push({ id: title, err: 'days 只能和 at 一起用' }); return; }
        const every = parseEvery(s.every);
        if (every == null) {
          out.push({ id: title, err: 'every 写法不对（示例 "30s" / "15m" / "2h"，最小 30 秒）' });
          return;
        }
        out.push({ id: title, q: run, args: args, first: first, runOnStart: runOnStart, mode: 'every', every: every });
        return;
      }

      const times = parseAt(s.at);
      if (times == null) {
        out.push({ id: title, err: 'at 写法不对（示例 "09:30" 或 "09:30:00"）' });
        return;
      }
      const days = parseDays(s.days);
      if (days == null) {
        out.push({ id: title, err: 'days 写法不对（示例 ["mon","fri"] / "weekdays" / "weekend"）' });
        return;
      }
      out.push({ id: title, q: run, args: args, first: first, runOnStart: runOnStart, mode: 'at', days: days, times: times });
    });
    return out;
  }

  /* 一条一条发：每条都是扁平对象，AHK 那边不用解析数组。
     sched-begin / sched-end 把整批括起来，AHK 收到 end 才重装排程表。 */
  function postSchedules() {
    if (!HAS_BRIDGE) return;                         /* 浏览器预览：没有调度 */
    const list = normalizeSchedules(state.cfg);
    post({ type: 'sched-begin' });
    list.forEach(t => {
      if (t.err) { post({ type: 'sched-task', id: t.id, err: t.err }); return; }
      post({
        type: 'sched-task', id: t.id, q: t.q, args: t.args, first: t.first,
        runOnStart: t.runOnStart || 0,
        mode: t.mode, days: t.days || '', times: t.times || '', every: t.every || 0
      });
    });
    post({ type: 'sched-end' });
  }

  /* ---------------------------------------------------------- 图标 */

  function iconFromExe(p) {
    if (!p || !/\.exe$/i.test(p)) return null;
    const hit = state.iconMap[p.toLowerCase()];
    if (hit) return hit;
    queueIcon(p);
    return null;
  }

  function resolveIconSrc(item) {
    const ic = (item.icon || '').trim();
    if (ic) {
      if (/^(https?:|data:)/i.test(ic)) return ic;
      if (isEmoji(ic)) return null;
      if (/\.(png|svg|jpe?g|gif|webp|ico|bmp)$/i.test(ic)) return fileUrl(absPath(ic));
      if (/\.exe$/i.test(ic)) return iconFromExe(absPath(ic));
    }
    /* webhook / jsonfile 没有可执行文件：一个用网络图标，一个用默认字母图标
       （别拿 file:// 路径去 iconFromExe，那是白跑一趟） */
    if (item.type === 'webhook' || item.type === 'jsonfile') return null;
    return iconFromExe(item.target);
  }

  let iconQueue = new Set();
  let iconTimer = 0;
  function queueIcon(p) {
    if (state.requested.has(p)) return;
    state.requested.add(p);
    iconQueue.add(p);
    if (iconTimer) return;
    iconTimer = setTimeout(() => {
      const paths = Array.from(iconQueue);
      iconQueue.clear();
      iconTimer = 0;
      if (!HAS_BRIDGE) return;
      window.chrome.webview.postMessage({ type: 'icons', paths: paths });
    }, 40);
  }

  function makeIcon(item, size) {
    const el = document.createElement('span');
    el.className = 'ic';
    el.style.width = el.style.height = size + 'px';
    el.style.fontSize = Math.round(size * 0.46) + 'px';
    el.style.borderRadius = Math.round(size * 0.28) + 'px';

    const src = resolveIconSrc(item);
    if (src) {
      const img = new Image();
      img.decoding = 'async';
      img.onerror = () => {
        el.classList.add('ic-emoji');
        el.textContent = firstChar(item.name);
        el.style.color = '#6b7280';
      };
      img.src = src;
      el.appendChild(img);
      return el;
    }
    if (item.icon && isEmoji(item.icon)) {
      el.classList.add('ic-emoji');
      el.textContent = item.icon;
      return el;
    }
    if (item.type === 'webhook' && !item.icon) {
      el.classList.add('ic-emoji');
      el.innerHTML = '<svg width="' + Math.round(size * 0.56) + '" height="' + Math.round(size * 0.56) +
        '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
        '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18a15 15 0 0 1 0-18"/></svg>';
      el.style.color = item.accent || '#3b82f6';
      return el;
    }
    /* 本地 JSON：一对花括号，比首字母更能说明"这是份数据" */
    if (item.type === 'jsonfile' && !item.icon) {
      el.classList.add('ic-emoji');
      el.innerHTML = '<svg width="' + Math.round(size * 0.56) + '" height="' + Math.round(size * 0.56) +
        '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M9 4.6c-1.5 0-2.2.8-2.2 2.2v2.5c0 1.2-.6 1.8-1.8 2.1 1.2.3 1.8.9 1.8 2.1v2.5c0 1.4.7 2.2 2.2 2.2"/>' +
        '<path d="M15 4.6c1.5 0 2.2.8 2.2 2.2v2.5c0 1.2.6 1.8 1.8 2.1-1.2.3-1.8.9-1.8 2.1v2.5c0 1.4-.7 2.2-2.2 2.2"/></svg>';
      el.style.color = item.accent || '#4b5563';
      return el;
    }
    el.style.background = tint(item);
    el.style.color = '#fff';
    el.textContent = firstChar(item.name);
    return el;
  }

  /* ---------------------------------------------------------- 匹配

     每条目预算一组「待匹配字段」，各自有权重，搜索结果 = 各字段里的最高分：
       name 100 · 全拼 97 · 拼音首字母 93 · keywords 85 · 关键词拼音 80/76
       副标题 62 · target 58 · args 50

     拼音是压在名字旁边的，不用往 keywords 里手工堆拼音：
       "jishiben" / "jsb" → 记事本，  "cgw" → 查公网 IP

     加分规则（fieldQuality）：全等 1.0 > 前缀 0.92 > 子串 0.70~0.83 > 模糊子序列 ≤0.66。
     「真子串」永远压着「跳着命中」，否则 fzf 式的松散匹配会把精确结果挤下去。 */

  const PY = window.__PY__ || null;

  function pyCall(fn, s) {
    if (!PY || !fn || !s) return '';
    try { return fn(s); } catch (e) { return ''; }
  }

  function isBoundaryAt(s, i) {
    if (i <= 0) return true;
    return /[\s\-_/.\\\n]/.test(s.charAt(i - 1));
  }

  /* fzf 风格子序列打分：贪婪前向匹配，按「密度 + 词边界 + 是否从头开始」给分 */
  function subseqQuality(hay, needle) {
    const n = hay.length, m = needle.length;
    if (m < 2 || m > n) return 0;

    let pos = -1, first = -1, last = -1, bnd = 0;
    for (let i = 0; i < m; i++) {
      const j = hay.indexOf(needle.charAt(i), pos + 1);
      if (j < 0) return 0;                   /* 有一个字符找不到 → 整条不命中 */
      if (first < 0) first = j;
      if (isBoundaryAt(hay, j)) bnd++;
      pos = j;
      last = j;
    }

    const density = m / (last - first + 1);
    let q = 0.26 + 0.26 * density + 0.05 * Math.min(bnd, 3) / 3;
    if (first === 0) q += 0.10;
    return Math.min(0.66, q);
  }

  function fieldQuality(hay, needle, fz) {
    if (!hay || !needle) return 0;
    if (hay === needle) return 1;

    const at = hay.indexOf(needle);
    if (at === 0) return 0.92;
    if (at > 0) {
      let q = 0.80 - Math.min(0.10, (at - 1) * 0.01);
      if (isBoundaryAt(hay, at)) q += 0.03;
      return q;
    }
    if (!fz) return 0;
    return subseqQuality(hay, needle);
  }

  const FIELD_W = {
    name: 1, namePy: 0.97, nameInit: 0.93,
    kw: 0.85, kwPy: 0.80, kwInit: 0.76,
    sub: 0.62, target: 0.58, args: 0.50
  };

  /* 索引缓存：配置不变就不重算拼音（每次按键都算上百个字会明显掉帧） */
  function fieldsOf(item) {
    const hit = state.index[item.id];
    if (hit) return hit;

    const name = String(item.name || '').toLowerCase();
    const kws = item.keywords || [];
    const kw = kws.join('\n').toLowerCase();
    const list = [{ t: name, w: FIELD_W.name, fz: 1 }];

    const nPy = pyCall(PY && PY.full, item.name).toLowerCase();
    const nInit = pyCall(PY && PY.initials, item.name).toLowerCase();
    if (nPy && nPy !== name) list.push({ t: nPy, w: FIELD_W.namePy, fz: 1 });
    if (nInit && nInit !== name && nInit !== nPy) list.push({ t: nInit, w: FIELD_W.nameInit, fz: 1 });

    if (kw) {
      list.push({ t: kw, w: FIELD_W.kw, fz: 1 });
      const kAll = kws.join(' ');
      const kPy = pyCall(PY && PY.full, kAll).toLowerCase();
      const kInit = pyCall(PY && PY.initials, kAll).toLowerCase();
      if (kPy) list.push({ t: kPy, w: FIELD_W.kwPy, fz: 1 });
      if (kInit && kInit !== kPy) list.push({ t: kInit, w: FIELD_W.kwInit, fz: 1 });
    }

    if (item.subtitle) list.push({ t: String(item.subtitle).toLowerCase(), w: FIELD_W.sub });
    /* target / args 只做「全等 / 前缀 / 子串」：路径太长，放开模糊会满屏噪音 */
    if (item.target) list.push({ t: String(item.target).toLowerCase(), w: FIELD_W.target });
    if (item.args) list.push({ t: String(item.args).toLowerCase(), w: FIELD_W.args });

    state.index[item.id] = list;
    return list;
  }

  function scoreOne(item, q) {
    const needle = String(q == null ? '' : q).toLowerCase();
    if (!needle) return 0;
    const fields = fieldsOf(item);
    let best = 0;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      const v = fieldQuality(f.t, needle, f.fz) * f.w;
      if (v > best) best = v;
      if (best >= 1) break;
    }
    return best > 0 ? Math.round(best * 100) : 0;
  }

  /* 多词按 AND 匹配：搜「查看 ip」也能命中「查看本机 IP」。
     没这条的话，带空格的输入既不会进参数态（词边界规则挡住了），
     又搜不到东西，等于死路。 */
  function scoreOf(item, q) {
    const terms = String(q == null ? '' : q).trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return 0;
    if (terms.length === 1) return scoreOne(item, terms[0]);

    let sum = 0;
    for (let i = 0; i < terms.length; i++) {
      const s = scoreOne(item, terms[i]);
      if (!s) return 0;
      sum += s;
    }
    return Math.round(sum / terms.length);
  }

  /* ---------------------------------------------------------- 渲染 */

  function render() {
    const parsed = parseQuery(state.q);
    let scope = parsed.scope;
    let term = parsed.term;
    const group = findGroup(parsed.groupId);

    /* 写了 @xxx 但没有这个分组：退回全量搜索，别让用户对着空列表发呆 */
    if ((scope === 'group' || scope === 'group-cmd') && !group)
      scope = term ? 'all' : 'group';

    state.scope = scope;
    state.groupId = group ? group.id : null;
    state.term = term;

    /* 出现空格、且前半截唯一命中一个「能吃参数」的条目 → 进参数态。
       state.param 一旦置上就锁定，后续输入全部算参数。 */
    if (!state.param && !state.noSplit) {
      const sp = splitArgs(state.q);
      if (sp) {
        state.param = { item: sp.item, head: sp.head };
        state.sel = 0;
        setInputTail(sp.tail);
      }
    }

    if (state.param) {
      state.results = [state.param.item];
      renderParamMode();
      return;
    }

    els.paramSection.hidden = true;
    els.listSection.hidden = false;
    renderNormal(scope, group, term);
  }

  function renderNormal(scope, group, term) {
    const base = sourceFor(scope, group, true);
    const q = term.toLowerCase();

    if (q) {
      state.results = base
        .map(it => {
          const s = scoreOf(it, q);
          /* 命中分 × 频率加成：只影响同档次的先后，不会让 60 分的条目翻过 100 分的 */
          return { it: it, s: s ? s * (1 + usageBoost(it.id) / 100) : 0 };
        })
        .filter(x => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .map(x => x.it);
    } else {
      /* 没关键词时按使用次数排；次数相同的保持配置顺序（Array#sort 是稳定的） */
      state.results = base.slice().sort((a, b) => usageCount(b.id) - usageCount(a.id));
    }
    if (state.sel >= state.results.length) state.sel = Math.max(0, state.results.length - 1);

    /* 常用卡片只在「全部视图 + 没有关键词」时出现 */
    const showPinned = !q && scope === 'all';
    els.pinnedSection.hidden = !showPinned;
    if (showPinned) renderPinned();

    renderChips();
    renderScopeTag();

    const titles = {
      'all': q ? '搜索结果' : '全部条目',
      'cmd': q ? '搜索结果 · 命令' : '命令',
      'group': q ? '搜索结果' : (group ? group.name : '分组'),
      'group-cmd': q ? '搜索结果' : (group ? group.name + ' · 命令' : '命令')
    };
    els.listTitle.textContent = titles[scope] || '全部条目';
    els.listCount.textContent = state.results.length + ' 项';

    renderList();
    updateHint();
  }

  /* ---------------------------------------------------------- 参数态渲染 */

  /* Windows 命令行里给单个 token 加引号（app / ahk 用；cmd 类型不加，原样拼）。
     规则和 launcher.ahk 的 QuoteArgv1 一致：反斜杠只在引号前面特殊，
     所以结尾的反斜杠必须翻倍，否则 `\\nas\share\` 会变成 `\\nas\share"`，
     把引号连同下一个参数一起吃掉（UNC 目录几乎都以反斜杠结尾）。 */
  function quoteWin(s) {
    const t = String(s == null ? '' : s);
    if (!t) return '""';
    if (!/[\s"]/.test(t)) return t;            /* 没有空白和引号就不用包 */
    let out = '', n = 0;
    for (const c of t) {
      if (c === '\\') { n++; continue; }
      if (c === '"') out += '\\'.repeat(2 * n) + '\\"';
      else out += '\\'.repeat(n) + c;
      n = 0;
    }
    out += '\\'.repeat(2 * n);
    return '"' + out + '"';
  }

  function baseName(p) {
    const s = String(p || '');
    const i = s.lastIndexOf('\\');
    return i >= 0 ? s.slice(i + 1) : s;
  }

  /* 参数态：输入框只放参数，主体变成左侧的 chip */
  function setInputTail(tail) {
    const item = state.param ? state.param.item : null;
    els.subjChip.hidden = false;
    els.subjName.textContent = item ? item.name : '';
    els.q.value = tail;
    els.q.placeholder = tailPlaceholder(item);
    try { els.q.setSelectionRange(tail.length, tail.length); } catch (e) {}
  }

  function tailPlaceholder(item) {
    const decl = (item && item.params) || [];
    if (!decl.length) return '参数，可留空';
    return '参数：' + decl.map(p => p.name).join(' ');
  }

  function setTail(v) {
    if (!state.param) return;
    els.q.value = v;
    state.q = state.param.head + ' ' + v;
    try { els.q.setSelectionRange(v.length, v.length); } catch (e) {}
    render();
  }

  /* 退出参数态：输入回到主体本身。
     为什么连参数一起丢掉：保留成 "记事本 x.txt" 的话，列表会按整串去搜，
     反而搜不到东西（实测 rows=0），而用户此刻想看的是主体还在不在。
     参数本身进了历史，重新打空格进参数态按 ↑ 就能取回。 */
  function exitParam() {
    if (!state.param) return;
    const head = state.param.head;
    state.param = null;
    state.noSplit = true;                 /* 否则 render 立刻又把它分回去 */
    state.histIdx = null;
    state.selTouched = false;
    els.subjChip.hidden = true;
    els.q.placeholder = PLACEHOLDER;
    els.q.value = head;
    state.q = head;
    try { els.q.setSelectionRange(head.length, head.length); } catch (e) {}
    render();
    els.q.focus();
  }

  function paramHistory(dir) {
    if (!state.param) return false;
    const list = historyOf(state.param.item.id);
    if (!list.length) return false;
    if (dir < 0 && els.q.value.trim() !== '') return false;   /* 有内容时别覆盖 */
    if (state.histIdx == null) state.histIdx = -1;
    state.histIdx += (dir < 0 ? 1 : -1);
    if (state.histIdx >= list.length) state.histIdx = 0;
    if (state.histIdx < 0) { state.histIdx = -1; setTail(''); return true; }
    setTail(list[state.histIdx]);
    return true;
  }

  /* ---------------------------------------------------------- 参数补全

     两种补全，都只在参数态生效：
       →   把「已输入的前缀」扩成最近一次完全匹配的历史（8.8 → 8.8.8.8）
       Tab 路径类参数补目录（C:\Win → C:\Windows\，多个候选先补公共前缀）

     Tab 需要读目录，页面没有文件系统权限，所以走 AHK：post {type:'fs'} →
     AHK 列目录 → 回 {type:'fs-result'}。请求带回 reqId，回来时如果输入已经变了
     就直接丢弃，避免"补到一半结果回来把用户新打的字覆盖掉"。 */

  const fsWait = new Map();
  let fsSeq = 0;

  function fsList(dir, cb) {
    if (!HAS_BRIDGE) { cb({ ok: false, err: '预览模式读不到目录，请在软件里试' }); return; }
    const id = 'f' + (++fsSeq);
    fsWait.set(id, cb);
    post({ type: 'fs', id: id, dir: dir });
    setTimeout(() => {
      if (!fsWait.has(id)) return;
      fsWait.delete(id);
      cb({ ok: false, err: '目录读取超时' });
    }, 3000);
  }

  function onFsResult(msg) {
    const cb = fsWait.get(msg.id);
    if (!cb) return;
    fsWait.delete(msg.id);
    cb({ ok: !!msg.ok, dir: msg.dir || '', err: msg.err || '', entries: msg.entries || [] });
  }

  /* tail 里最后一段（引号感知）的范围；尾随空格时 start === len，即"正在打新 token" */
  function lastTokenRange(s) {
    const str = String(s || '');
    let quote = '', start = 0;
    for (let i = 0; i < str.length; i++) {
      const c = str.charAt(i);
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (/\s/.test(c)) {
        start = i + 1;
      }
    }
    return { start: start, end: str.length };
  }

  function joinPath(a, b) {
    const x = String(a || '').replace(/\//g, '\\');
    const y = String(b || '').replace(/\//g, '\\');
    if (!x) return y;
    if (!y) return x;
    return x.replace(/\\+$/, '') + '\\' + y.replace(/^\\+/, '');
  }

  /* 当前 token 拆成「要列哪个目录」+「已经打了的目录名前缀」 */
  function splitForComplete(tok, workdir) {
    const s = String(tok || '');
    const cut = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
    const dirPart = cut >= 0 ? s.slice(0, cut + 1) : '';
    const prefix = cut >= 0 ? s.slice(cut + 1) : s;

    let base;
    if (/^[a-zA-Z]:/.test(dirPart) || dirPart.charAt(0) === '\\' || dirPart.charAt(0) === '/')
      base = dirPart;
    else
      base = joinPath(workdir, dirPart);

    return { base: base, prefix: prefix, dirPart: dirPart };
  }

  function longestCommonPrefix(list) {
    if (!list.length) return '';
    let p = list[0];
    for (let i = 1; i < list.length; i++) {
      let j = 0;
      while (j < p.length && j < list[i].length && p.charAt(j).toLowerCase() === list[i].charAt(j).toLowerCase()) j++;
      p = p.slice(0, j);
      if (!p) break;
    }
    return p;
  }

  /* 正在编辑的参数声明（只是给"这个参数是不是路径"做参考，取不到也不影响） */
  function currentParamDecl(item) {
    const decl = (item && item.params) || [];
    if (!decl.length) return null;
    const v = els.q.value;
    if (/\s$/.test(v)) return null;
    const i = splitQuoted(v).length - 1;
    return (i >= 0 && i < decl.length) ? decl[i] : null;
  }

  /* 这一段的输入看起来像路径吗？
     webhook 的参数默认不是路径（除非声明 type: "path"），其余动作型条目只要带分隔符就算 */
  function looksPathy(tok, item) {
    if (!tok) return false;
    const d = currentParamDecl(item);
    if (d && /^(path|dir|file)$/i.test(String(d.type || ''))) return true;
    if (item.type === 'webhook' && !(d && d.type)) return false;
    return /[\\/]/.test(tok) || /^[a-zA-Z]:/.test(tok) || /^\.{1,2}$/.test(tok);
  }

  /* 引号包裹的 token：拆出「引号 / 内容 / 是否已闭合」，补完再按原样拼回去。
     不拆的话 `"C:\Program Files` 会带着引号去解析，目录直接被拼成非法路径。 */
  function unquoteToken(raw) {
    const s = String(raw || '');
    const q = s.charAt(0);
    if (q !== '"' && q !== "'") return { q: '', tok: s, closed: false };
    const closed = s.length > 1 && s.charAt(s.length - 1) === q;
    return { q: q, tok: s.slice(1, closed ? s.length - 1 : s.length), closed: closed };
  }

  /* Tab：目录补全。返回 true 表示"已接管这次按键"（可能是异步的） */
  function completePath() {
    if (!state.param) return false;
    const item = state.param.item;
    const tail = els.q.value;
    const range = lastTokenRange(tail);
    const raw = tail.slice(range.start, range.end);
    const uq = unquoteToken(raw);
    const tok = uq.tok;
    if (!looksPathy(tok, item)) return false;

    const sp = splitForComplete(tok, item.workdir || scriptDir);
    const wrap = v => (uq.q || '') + v + (uq.closed ? uq.q : '');

    fsList(sp.base, res => {
      if (els.q.value !== tail) return;          /* 用户已经改了输入，结果作废 */
      if (!res.ok) { toast(res.err || '目录读取失败'); return; }

      const pre = sp.prefix.toLowerCase();
      const hits = res.entries.filter(e => String(e.n).toLowerCase().startsWith(pre));
      if (!hits.length) { setTail(tail + ' '); return; }   /* 没候选就当分隔空格 */

      if (hits.length === 1) {
        const e = hits[0];
        setTail(tail.slice(0, range.start) + wrap(sp.dirPart + e.n + (e.d ? '\\' : '')));
        return;
      }

      const cp = longestCommonPrefix(hits.map(e => String(e.n)));
      if (cp.length > sp.prefix.length) {
        setTail(tail.slice(0, range.start) + wrap(sp.dirPart + cp));
        const nd = hits.filter(e => e.d).length;
        toast('补到 "' + cp + '"，' + hits.length + ' 个候选（' + nd + ' 个目录）· 再按 Tab 看更多');
      } else {
        const head = hits.slice(0, 8).map(e => e.n + (e.d ? '\\' : '')).join('   ');
        toast('候选：' + head + (hits.length > 8 ? '  …' : ''), 3600);
      }
    });
    return true;
  }

  /* 光标是否停在末尾、且没选中一段文本 —— 此时空格抢键才不会吃掉用户正在编辑的内容 */
  function caretAtEnd() {
    try {
      const v = els.q.value;
      return els.q.selectionStart === v.length && els.q.selectionEnd === v.length;
    } catch (e) {
      return true;                        /* 取不到就按"在末尾"处理，老浏览器也能用 */
    }
  }

  /* →：用最近一次的历史把当前前缀补全。有多个可补时取最近的那条。 */
  function histComplete() {
    if (!state.param) return false;
    const v = els.q.value;
    if (!v) return false;
    try {
      if (els.q.selectionStart !== v.length || els.q.selectionEnd !== v.length) return false;
    } catch (e) {}

    const list = historyOf(state.param.item.id);
    for (let i = 0; i < list.length; i++) {
      const h = list[i];
      if (h !== v && h.length > v.length && h.toLowerCase().startsWith(v.toLowerCase())) {
        setTail(h);
        return true;
      }
    }
    return false;
  }

  function updateHint() {
    if (!els.hintArgs) return;
    const it = state.results[state.sel];
    els.hintArgs.hidden = !!(state.param || !it || !takesArgs(it));
  }

  function renderParamMode() {
    const item = state.param.item;
    els.pinnedSection.hidden = true;
    els.listSection.hidden = true;
    els.paramSection.hidden = false;
    els.chips.hidden = true;
    renderScopeTag();

    els.subjChip.hidden = false;
    els.subjName.textContent = item.name;
    els.paramName.textContent = item.name;
    els.paramKind.textContent = kindLabel(item);
    els.paramKind.className = 'pkind' + (item.type === 'webhook' ? ' pkind-http' : '');

    const decl = item.params || [];
    const tail = els.q.value;
    const table = els.paramTable;
    table.innerHTML = '';

    const assigned = decl.length ? assignTokens(item, tail) : { values: {}, extra: 0, extras: [] };
    const w = applyParams(item, tail);
    const applied = w.item;
    /* 参数态里「缺」要按声明算全，不看模板用没用到 —— 人在这儿就是要看清单 */
    const resolved = resolveParamValues(item, assigned.values);
    const missing = resolved.missing;

    if (decl.length) {
      decl.forEach(p => {
        const given = assigned.values[p.name];
        const has = given != null && given !== '';
        const val = has ? given : (resolved.args[p.name] || '');

        const row = document.createElement('div');
        row.className = 'pitem' + (missing.indexOf(p.name) >= 0 ? ' miss' : '');

        const key = document.createElement('span');
        key.className = 'pkey';
        key.textContent = p.name;

        const lbl = document.createElement('span');
        lbl.className = 'plbl';
        lbl.textContent = p.label || '';

        const v = document.createElement('span');
        v.className = 'pval' + (val ? '' : ' ph');
        v.textContent = val || (p.placeholder || (p.optional ? '可留空' : '必填'));

        const st = document.createElement('span');
        st.className = 'pstate';
        st.textContent = has ? '' : (val ? '默认' : (p.optional ? '可选' : '缺'));

        row.appendChild(key);
        row.appendChild(lbl);
        row.appendChild(v);
        row.appendChild(st);
        table.appendChild(row);
      });
    } else {
      const hint = document.createElement('div');
      hint.className = 'pfree';
      hint.textContent = decl.length
        ? '这些变量会被替换进 target / args：' + decl.map(p => '{{' + p.name + '}}').join(' ')
        : (item.type === 'cmd'
          ? '整段内容会原样追加到命令行末尾，引号和重定向都交给 cmd 解析'
          : '按空格分开的每个参数会各自加引号，再追加到程序后面');
      table.appendChild(hint);
    }

    /* 预览：把拼接结果直接摆出来，最省心的验证方式 */
    let head = '将执行';
    let preview = '';

    if (item.type === 'download') {
      head = '将下载';
      preview = 'GET ' + buildUrl(applied) +
        '  →  ' + (applied.savePath || '系统「下载」目录') + '\\' +
        (applied.fileName || '（沿用远端文件名）');
    } else if (item.type === 'jsonfile') {
      head = '将读取';
      preview = applied.target || '（还没写路径）';
    } else if (item.type === 'webhook') {
      head = applied.multipart ? '将上传' : '将请求';
      preview = (item.method || 'GET') + ' ' + buildUrl(applied);
      if (applied.multipart) {
        const fl = applied.multipart.files;
        preview += '  →  ' + fl.length + ' 个文件'
          + (fl.length ? '（' + fl.map(f => f.field + '=' + baseName(f.path)).join('、') + '）' : '');
      }
    } else if (item.type === 'cmd') {
      preview = applied.target + (w.argvRaw ? ' ' + w.argvRaw : '');
    } else if (item.type === 'ahk') {
      preview = 'AutoHotkey64.exe ' + quoteWin(baseName(applied.target)) +
        (applied.args ? ' ' + applied.args : '') +
        (w.argv.length ? ' ' + w.argv.map(quoteWin).join(' ') : '');
    } else {
      preview = baseName(applied.target) +
        (applied.args ? ' ' + applied.args : '') +
        (w.argv.length ? ' ' + w.argv.map(quoteWin).join(' ') : '');
    }

    els.paramPreviewLabel.textContent = head;
    els.paramPreview.textContent = preview || '（空）';
    els.paramLine.classList.toggle('bad', missing.length > 0);

    const bits = [];
    if (missing.length) bits.push('还缺：' + missing.join('、'));
    if (assigned.extra) bits.push(assigned.extra + ' 个多余参数会被忽略');
    if (!decl.length) bits.push('空格分隔多个参数，含空格用引号');
    if (!tail.trim()) {
      const hist = historyOf(item.id);
      if (hist.length) bits.push('↑ 上次：' + hist[0]);
    }
    const pathy = item.type === 'app' || item.type === 'cmd' || item.type === 'ahk' ||
      decl.some(p => /^(path|dir|file)$/i.test(String(p.type || '')));
    if (pathy) bits.push('Tab 补路径 · → 补上次');
    bits.push('Enter 运行 · Esc 退出参数');
    els.paramNote.textContent = bits.join(' · ');

    updateHint();
  }

  function renderChips() {
    const box = els.chips;
    if (!box) return;
    box.innerHTML = '';
    if (!state.groups.length) {
      box.hidden = true;
      return;
    }
    box.hidden = false;

    const mk = (label, gid) => {
      const b = document.createElement('button');
      b.className = 'chip' + (state.groupId === gid ? ' on' : '');
      b.textContent = label;
      b.addEventListener('click', () => setQuery(chipQuery(gid)));
      return b;
    };
    box.appendChild(mk('全部', null));
    state.groups.forEach(g => box.appendChild(mk(g.name, g.id)));
  }

  /* 点分组胶囊时保留命令模式与关键词，只换分组前缀 */
  function chipQuery(gid) {
    const keepCmd = state.scope === 'cmd' || state.scope === 'group-cmd';
    return (gid ? '@' + gid : '') + (keepCmd ? '>' : '') + (state.term || '');
  }

  function renderScopeTag() {
    const tag = els.scopeTag;
    if (!tag) return;
    if (state.scope === 'all') {
      tag.hidden = true;
      return;
    }
    tag.hidden = false;
    els.scopeText.textContent = state.scope === 'cmd' || state.scope === 'group-cmd' ? '命令' : '分组';
  }

  function setQuery(s) {
    state.param = null;
    state.noSplit = false;
    state.histIdx = null;
    if (els.subjChip) els.subjChip.hidden = true;
    if (els.q) els.q.placeholder = PLACEHOLDER;
    els.q.value = s;
    state.q = s;
    state.sel = 0;
    state.selTouched = false;
    render();
    els.q.focus();
  }

  function renderPinned() {
    const box = els.pinned;
    box.innerHTML = '';
    els.pinnedHint.textContent = state.pinned.length + ' 个置顶';
    state.pinned.forEach(item => {
      const card = document.createElement('div');
      card.className = 'card';
      card.title = `${item.name}\n${item.target}`;
      if (item.accent) card.style.setProperty('--tint', item.accent + '33');
      card.appendChild(makeIcon(item, 30));
      const nm = document.createElement('div');
      nm.className = 'card-name';
      nm.textContent = item.name;
      card.appendChild(nm);
      card.addEventListener('click', () => launch(item));
      box.appendChild(card);
    });
  }

  /* 当前范围里有多少 hidden 条目（给了 term 就只算能命中它的）。
     用途只有一个：列表空的时候解释「为什么搜不到」—— 只报个数，不列名字，
     这些条目本来就不想让人在界面里看到。 */
  function hiddenHitCount(term) {
    let pool = state.all.filter(it => it.hidden);
    if (state.scope === 'cmd' || state.scope === 'group-cmd')
      pool = pool.filter(it => CMD_TYPES[it.type]);
    if (state.scope === 'group' || state.scope === 'group-cmd') {
      const g = findGroup(state.groupId);
      if (g) pool = pool.filter(it => it.group === g.id);
    }
    const q = String(term || '').toLowerCase();
    return q ? pool.filter(it => scoreOf(it, q) > 0).length : pool.length;
  }

  function renderList() {
    const box = els.list;
    box.innerHTML = '';

    if (!state.results.length) {
      els.empty.hidden = false;
      if (state.scope === 'cmd' || state.scope === 'group-cmd')
        els.emptyText.textContent = state.term ? '没有匹配的命令' : '这个范围里没有命令、请求或下载';
      else if (state.scope === 'group' && !state.term)
        els.emptyText.textContent = state.groupId ? '这个分组还没有条目' : '没有这个分组';
      else
        els.emptyText.textContent = state.q ? '没有匹配的结果' : '配置里还没有条目';

      /* 空列表本身是对的（hidden 就该搜不到），但必须给个解释 ——
         否则用户会以为配置没生效，转头去翻 JSON 找半天 */
      const hid = hiddenHitCount(state.term);
      if (hid) {
        els.emptyText.textContent += state.term
          ? '（另有 ' + hid + ' 项设了 hidden，不在界面显示）'
          : '（有 ' + hid + ' 项设了 hidden，不在界面显示；ql 与定时任务照旧可用）';
      }
      return;
    }
    els.empty.hidden = true;

    const frag = document.createDocumentFragment();
    state.results.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'row' + (idx === state.sel ? ' sel' : '');
      row.dataset.idx = idx;

      row.appendChild(makeIcon(item, 26));

      const main = document.createElement('div');
      main.className = 'row-main';
      const nm = document.createElement('div');
      nm.className = 'row-name';
      nm.textContent = item.name;
      main.appendChild(nm);
      if (item.subtitle) {
        const sub = document.createElement('div');
        sub.className = 'row-sub';
        sub.textContent = item.subtitle;
        main.appendChild(sub);
      }
      row.appendChild(main);

      /* 无关键词浏览时露一下使用次数，让排序有据可查（只显示用过的） */
      const n = usageCount(item.id);
      if (!state.term && n > 0) {
        const use = document.createElement('span');
        use.className = 'row-use';
        use.textContent = n > 99 ? '99+' : '×' + n;
        use.title = '已使用 ' + n + ' 次';
        row.appendChild(use);
      }

      const kind = document.createElement('span');
      kind.className = 'row-kind'
        + (item.type === 'webhook' ? ' row-kind-http' : '')
        + (item.type === 'download' ? ' row-kind-dl' : '')
        + (item.type === 'jsonfile' ? ' row-kind-file' : '');
      kind.textContent = kindLabel(item);
      row.appendChild(kind);

      const ent = document.createElement('span');
      ent.className = 'row-enter';
      ent.textContent = '⏎';
      row.appendChild(ent);

      row.addEventListener('click', () => { state.sel = idx; doLaunch(); });
      /* 鼠标悬停只挪高亮，不置 selTouched：光标本来就可能停在列表上，
         一悬停就让空格变成"进参数态"，多词搜索会被莫名其妙地打断 */
      row.addEventListener('mouseenter', () => { state.sel = idx; highlight(); });
      frag.appendChild(row);
    });
    box.appendChild(frag);
    highlight();
  }

  function highlight() {
    const rows = els.list.children;
    for (let i = 0; i < rows.length; i++) {
      const on = i === state.sel;
      rows[i].classList.toggle('sel', on);
      if (on && rows[i].scrollIntoView) {
        rows[i].scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function moveSel(delta) {
    if (!state.results.length) return;
    state.sel = (state.sel + delta + state.results.length) % state.results.length;
    state.selTouched = true;              /* 空格从此对这个高亮行生效，见 spaceTarget */
    highlight();
  }

  /* ---------------------------------------------------------- 动作 */

  function launch(item, tail, opts) {
    if (!item) return false;
    const raw = tail == null ? '' : String(tail);
    /* 命令行发起的执行：缺参数时不能"送进参数态"（窗口多半是隐藏的，没人能接着敲），
       必须直接失败并把原因回给调用方 */
    const cli = !!(opts && opts.cli);
    /* 定时调度发起的执行：同样没人看着，而且不能动界面（不弹结果面板、不计使用频率） */
    const quiet = !!(opts && opts.quiet);
    /* 由 _ql_callback 触发的执行：和 CLI 一样"没人能接着敲"，区别是它不能报错给人看，
       只能记日志、然后跳过 —— 远端不该因为本机少配了一条条目而弹一堆错误 */
    const cb = !!(opts && opts.cb);
    const chain = (opts && opts.chain) || null;
    /* 回调的 params：按参数名给值，不走文本切分（值里的空格/引号不会被拆坏） */
    const preset = (opts && opts.preset) || null;

    /* 模板里写了个没声明的变量：宁可拒绝，也别悄悄替换成空串跑出个歪结果。
       载入配置时就查过一遍（见 templateIssues），这里是最后一道闸。 */
    if (item.tplErr && item.tplErr.length) {
      const msg = '配置有误：' + item.tplErr.join('；');
      if (cli) { cliDone(4, msg); return false; }
      if (cb) { cbLog('跳过 ' + item.id + '：' + msg); return false; }
      toast(msg, 5000);
      return false;
    }

    /* 声明了 params 的条目：先把模板填好，再决定末尾还要追加什么 */
    const w = applyParams(item, raw, preset);

    if (w.missing.length) {
      /* 点了没填参数的必填条目：别直接报错，把人送进参数态 */
      if (cli) { cliDone(3, '还缺参数：' + w.missing.join('、')); return false; }
      /* 回调更糟：窗口可能根本没露脸，进参数态等于卡在一个没人看得见的界面里 */
      if (cb) { cbLog('跳过 ' + item.id + '：还缺必填参数 ' + w.missing.join('、')); return false; }
      if (!raw.trim()) { enterParamFor(item); return false; }
      toast('还缺参数：' + w.missing.join('、'));
      return false;
    }

    if (item.type === 'webhook' || item.type === 'download' || item.type === 'jsonfile') {
      if (item.type === 'download') runDownload(w.item, cli, quiet);
      else if (item.type === 'jsonfile') runLocalJson(w.item, cli, quiet);
      else runWebhook(w.item, raw, cli, quiet, chain);
      if (!quiet) bumpUsage(item);
      return true;
    }

    post({
      type: 'run',
      id: item.id,
      name: item.name,
      kind: item.type,
      target: w.item.target,
      args: w.item.args,
      workdir: w.item.workdir,
      argv: w.argv,
      /* cmd 类型要的是原文（引号、重定向都交给 cmd 自己解释） */
      argvRaw: item.type === 'cmd' ? w.argvRaw : '',
      /* 带 rid 时 AHK 会把启动结果回执回来（见 run-ack） */
      cli: cli && cliCur ? cliCur.rid : ''
    });
    /* 自动跑的不计入"使用频率"：否则每天定时跑的任务会把搜索排序顶到最前面 */
    if (!quiet) bumpUsage(item);
    return true;
  }

  /* 直接进入某条目的参数态：等价于替用户敲了「名字 + 空格」。
     以前是绕回文本（setQuery(item.name + ' ')）让 render 的拆分规则再接一手，
     同名条目会拆不开（exact > 1 → 不分裂），于是空格点下去像没反应。
     现在直接置参数态，不再依赖文本能不能重新拆回来。 */
  function enterParamFor(item) {
    if (!item) return;
    state.param = { item: item, head: item.name };
    state.noSplit = false;
    state.histIdx = null;
    state.sel = 0;
    state.selTouched = false;
    state.q = item.name + ' ';
    setInputTail('');                     /* 芯片写名字、输入框清空、占位符换成参数提示 */
    render();
    els.q.focus();
  }

  /* file:///C:/a%20b/拖入.txt → C:\a b\拖入.txt；file://server/share/x → \\server\share\x
     解 URL 放在页面做：`new URL` + decodeURIComponent 本来就干这个，
     宿主侧的 PathCreateFromUrlW 会把多字节字符按"一个字节一个字符"解，中文必乱。 */
  function fileUrlToPath(uri) {
    let u;
    try { u = new URL(String(uri || '')); } catch (e) { return ''; }
    if (String(u.protocol || '').toLowerCase() !== 'file:') return '';
    let p = u.pathname || '';
    try { p = decodeURIComponent(p); } catch (e) { /* 不是合法转义就按原文用 */ }
    const host = String(u.hostname || '');
    if (host && host.toLowerCase() !== 'localhost') {
      /* UNC：\\服务器\共享\… */
      return ('\\\\' + host + p).replace(/\//g, '\\');
    }
    /* 本地：pathname 一定以 / 开头，去掉它再换反斜杠（保留 \\?\ 这类前缀不管） */
    return p.replace(/^\//, '').replace(/\//g, '\\');
  }

  /* ---------------------------------------------------------- 拖文件进来

     WebView2 默认把"拖进窗口的文件"当成一次**顶层导航**（file:///C:/…），
     等于整个界面被换成文件内容 —— 看上去就像"程序拿它打开了文件"。
     页面自己救不了：DataTransfer 里的 File 只有名字、没有路径（Chromium 的安全设计），
     所以由 AHK 在 NavigationStarting 里把那次导航拦下，把 URI 送到这里
     （见 launcher.ahk 的 OnNavStarting）。

     落到哪里：等价于"把这段路径粘贴进参数"——
       · 已在参数态 → 补到参数末尾（含空格自动加引号，和手打一样）
       · 没在参数态 → 先为高亮的那一条进参数态（拖文件是个明确动作，不再要求先按过 ↑↓）
       · 高亮项不吃参数 → 就当普通文本插到光标处
     ---------------------------------------------------------- */
  function onDropped(uri) {
    const p = fileUrlToPath(uri);
    if (!p) return;
    const text = /\s/.test(p) ? '"' + p + '"' : p;
    try { els.q.focus(); } catch (e) {}

    if (!state.param) {
      const it = state.results[state.sel];
      if (it && takesArgs(it)) enterParamFor(it);
    }
    if (state.param) {
      const cur = els.q.value;
      setTail(cur + (cur && !/\s$/.test(cur) ? ' ' : '') + text);
    } else {
      insertAtCaret(text);
    }
    toast('已填入路径：' + (p.length > 60 ? p.slice(0, 58) + '…' : p), 2600);
  }

  /* 把一段文本"粘贴"进搜索框：走同一条 input 流程，光标停在插入内容之后 */
  function insertAtCaret(text) {
    const v = els.q.value;
    let s = v.length, e = v.length;
    try { s = els.q.selectionStart; e = els.q.selectionEnd; } catch (e2) {}
    els.q.value = v.slice(0, s) + text + v.slice(e);
    const pos = s + text.length;
    try { els.q.setSelectionRange(pos, pos); } catch (e2) {}
    els.q.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /* Enter：参数态就带上参数，否则按老行为 */
  function doLaunch() {
    const item = state.results[state.sel];
    if (!item) return;
    const tail = state.param ? els.q.value : '';
    if (state.param) pushHistory(item.id, tail);

    const ok = launch(item, tail);
    /* 参数态启动成功就把输入清干净：否则下次唤出还停在参数态，
       新输入会被拼到旧主体后面（实测踩过）。
       非参数态的启动保持原行为（窗口隐藏，查询留着）。 */
    if (ok && state.param && item.type !== 'webhook' && item.type !== 'download'
      && item.type !== 'jsonfile') setQuery('');
  }

  /* ---------------------------------------------------------- Webhook */

  function toQueryString(q) {
    if (!q) return '';
    const pairs = [];
    if (Array.isArray(q)) {
      q.forEach(x => { if (x) pairs.push(String(x)); });
    } else if (typeof q === 'object') {
      Object.keys(q).forEach(k => {
        const v = q[k];
        if (v == null) return;
        pairs.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
      });
    } else {
      pairs.push(String(q));
    }
    return pairs.join('&');
  }

  function buildUrl(item) {
    const base = item.target || '';
    const qs = toQueryString(item.query);
    if (!qs) return base;
    return base + (base.indexOf('?') >= 0 ? '&' : '?') + qs;
  }

  function buildBody(item) {
    const m = (item.method || 'GET').toUpperCase();
    if (m === 'GET' || m === 'HEAD') return '';
    const b = item.body;
    if (b == null || b === '') return '';
    return typeof b === 'string' ? b : JSON.stringify(b);
  }

  function headerLines(item) {
    const h = item.headers;
    const lines = [];
    if (Array.isArray(h)) {
      h.forEach(x => { if (x) lines.push(String(x)); });
    } else if (h && typeof h === 'object') {
      Object.keys(h).forEach(k => lines.push(k + ': ' + h[k]));
    }
    /* 有请求体又没说 Content-Type，默认按 JSON 发。
       multipart 的 Content-Type 带 boundary，只能由 AHK 拼好之后再加 ——
       这里先补一个 application/json，到那边就成了两个 Content-Type 头。 */
    const body = item.multipart ? '' : buildBody(item);
    if (body && !lines.some(l => /^content-type\s*:/i.test(l)))
      lines.push('Content-Type: application/json; charset=utf-8');
    return lines;
  }

  /* 把 multipart 压平成两个字符串数组交给 AHK。
     AHK 那边只有 JsonStr / JsonStrArray 这种「取顶层字段」的正则，
     取不出 multipart.files 这种嵌套结构。分隔符用 \u0001（SOH）：
     它不可能出现在用户填的字段名或路径里，比 tab、竖线都安全。 */
  const MP_SEP = '\u0001';
  function mpFlat(item) {
    const mp = item.multipart;
    if (!mp) return { files: [], fields: [] };
    return {
      files: (mp.files || []).map(f =>
        [f.field, f.path, f.filename || '', f.type || ''].join(MP_SEP)),
      fields: Object.keys(mp.fields || {}).map(k => [k, mp.fields[k]].join(MP_SEP))
    };
  }

  function runWebhook(item, raw, cli, quiet, chain) {
    const id = 'r' + (++state.reqSeq).toString(36) + '-' + Date.now().toString(36);
    /* 链跟着请求走：回调要判断"这条命令是不是这条链的祖先"，必须知道这次请求
       是从哪条链上来的。手动 / 定时发起的，链就是它自己。
       quiet 也记进链里 —— 它表达的是"这次有没有人在看"，和"要不要占结果面板"
       是两件事（链上的请求一律不占面板，但人工触发的链仍然该弹提示框）。 */
    state.pending.set(id, {
      item: item, cli: !!cli, quiet: !!quiet,
      chain: chain || { path: [item.id], depth: 0, quiet: !!quiet }
    });

    /* 定时调度触发的请求不碰结果面板：窗口是藏着的，占了面板反而让用户
       下次开窗看到一条莫名其妙的旧结果。结果摘要已经进 sched.log 了。 */
    if (!quiet) {
      state.result = {
        id: id, item: item, loading: true, ok: true,
        status: 0, ms: 0, body: '', error: '', truncated: 0, view: 'body'
      };
      renderResult();
    }

    if (!HAS_BRIDGE) {
      /* 浏览器预览：给一份假响应，方便调样式 */
      setTimeout(() => {
        state.pending.delete(id);
        state.result = {
          id: id, item: item, loading: false, ok: true,
          status: 200, ms: 128, body: DEMO_RESPONSE, error: '', truncated: 0, view: 'body'
        };
        renderResult();
      }, 320);
      return;
    }

    const mp = mpFlat(item);
    /* quiet 要带给 AHK：回调的"安静模式"（定时链路不弹模态框）由它决定 */
    post({
      type: 'http',
      id: id,
      method: item.method,
      url: buildUrl(item),
      headers: headerLines(item),
      body: buildBody(item),
      timeout: item.timeout,
      bindIp: item.bindIp || '',
      resolve: item.resolve || [],
      quiet: quiet ? 1 : 0,
      mpFiles: mp.files,
      mpFields: mp.fields
    });
  }

  function onHttpResult(msg) {
    const pend = state.pending.get(msg.id);
    state.pending.delete(msg.id);
    /* 回调必须在所有早退之前处理：定时（安静）请求、面板已被关掉、命令行收尾
       这几种情况都会提前 return，但"接口说了要执行什么"和这些无关。 */
    if (msg.cb) {
      try { cbDispatch(msg.cb, pend, msg); }
      catch (e) { cbLog('内部错误：' + ((e && e.message) || e)); }
    }
    const wasCli = !!(pend && pend.cli);
    if (pend && pend.quiet) {
      cliDone(msg.ok ? 0 : 4, msg.ok
        ? ('HTTP ' + (msg.status | 0) + ' · ' + (msg.ms | 0) + 'ms')
        : ('请求失败：' + (msg.error || '未知错误')));
      return;
    }
    if (!state.result || state.result.id !== msg.id) {   /* 过期结果直接丢 */
      if (wasCli) cliDone(4, '结果面板已被关闭，取不到这次请求的结果');
      return;
    }

    state.result = {
      id: msg.id,
      item: pend ? pend.item : state.result.item,
      loading: false,
      ok: !!msg.ok,
      status: msg.status | 0,
      ms: msg.ms | 0,
      body: msg.body || '',
      error: msg.error || '',
      truncated: msg.truncated | 0,
      view: 'body'
    };
    renderResult();

    if (wasCli) {
      cliDone(msg.ok ? 0 : 4, msg.ok
        ? ('HTTP ' + (msg.status | 0) + ' · ' + (msg.ms | 0) + 'ms')
        : ('请求失败：' + (msg.error || '未知错误')));
    }
  }

  /* ---------------------------------------------------------- 回调（_ql_callback）

     远端接口在响应**根对象**上带一个 _ql_callback，就按里面的 actions 执行本地动作；
     没有这个键就什么都不发生（现有行为一字不变）。

     AHK 只负责两件本地才能做的事：把这块原始 JSON 从正文里切出来（正文在它手上，
     400KB 截断也发生在切之后），以及把提示框画出来（native / custom 两套，见
     cbCfg 的 popup）。解析与执行都在这里 —— WebView 的
     JSON.parse 稳妥，而"调用某个条目"直接复用 launch()，app / cmd / ahk / url /
     folder / webhook / download / jsonfile 一次性全覆盖，不用在 AHK 里再写一份
     拼 URL、组 multipart 的实现。

     防环：每条请求带着一条链（path = 链上已经跑过的条目 id，按顺序）。回调要跑 X 时，
     X 是链上的**祖先**才阻断 —— 兄弟不算（A 同时调 B 和 C 都放行），A→B→A 这种真环
     第一步就被挡下。maxDepth 只是兜底，防的是"判不出 id"的情形。
     ---------------------------------------------------------- */

  const CB_TEXT_MAX = 2000;     /* 和 launcher.ahk 的 CB_TEXT_MAX 对齐 */
  const CB_TITLE_MAX = 120;
  /* 回调动作里的响应模板。写法刻意和条目的 {{参数}} 一致（含 {{{{ 转义），
     只有命名空间不同 —— 见 cbValue。方括号是给数组下标留的：{{body.list[0]}}。 */
  const CB_TPL_RE = /\{\{\{\{|\}\}\}\}|\{\{\s*([\w.[\]-]+)\s*\}\}/g;

  /* 配置块：config.json 顶层的 callback。不写就全用默认值 ——
     老配置一个字都不用改，加完功能立刻能用。 */
  function cbCfg() {
    const c = (state.cfg && !Array.isArray(state.cfg) && state.cfg.callback) || {};
    /* 写了数字就夹进 1~20；写错（字符串、null、NaN）才退回默认 ——
       写成 0 的意思是"别执行"，夹到 1 比悄悄按 5 处理更可预期 */
    const clamp = (v, def) => {
      const n = Number(v);
      return (v == null || v === '' || !isFinite(n)) ? def : Math.max(1, Math.min(20, Math.floor(n)));
    };
    return {
      enabled: c.enabled !== false,
      /* 单次响应最多几个动作 / 一条链最多几跳。两个独立，各自兜一层 */
      max: clamp(c.max, 5),
      maxDepth: clamp(c.maxDepth, 5),
      /* 非空 = 只有这些 id 能被回调拉起（远端可控的东西，得留个闸） */
      allow: Array.isArray(c.allow) ? c.allow.map(String) : [],
      /* 定时任务触发的链：默认只托盘提示，不弹模态框 */
      onQuiet: String(c.onQuiet || '').toLowerCase() === 'popup' ? 'popup' : 'notify',
      /* 弹窗机制：native = 系统消息框（缺省），custom = 自绘窗口。
         custom 眼下只多一层样式，留着是给将来 —— 回调要返回带样式的文本 / 图片 /
         HTML 时，MsgBox 装不下。写错的值一律回落 native：少写一个字母不该变成
         "什么都不弹"。 */
      popup: ['custom', 'gui', 'window'].indexOf(String(c.popup || '').toLowerCase()) >= 0
        ? 'custom' : 'native'
    };
  }

  function cbLog(text) {
    post({ type: 'cb-log', text: String(text) });
  }

  function cbType(v) {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    if (s === 'msg' || s === 'popup' || s === 'box' || s === 'message') return 'msg';
    if (s === 'run' || s === 'exec' || s === 'launch' || s === 'cmd') return 'run';
    return '';
  }

  function cbLevel(v) {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    if (s === 'error' || s === 'err' || s === 'fail' || s === 'failed' || s === 'danger') return 'error';
    return 'success';
  }

  /* 把 _ql_callback 这块原始 JSON 归一成动作列表。宽容：数组、单个对象、
     {actions:[…]}、{actions:{…}} 都认 —— 远端不该为了配合我们写得多别扭。 */
  function cbParse(raw) {
    let data;
    try { data = JSON.parse(raw); }
    catch (e) { return { actions: [], err: 'JSON 解析失败：' + ((e && e.message) || e) }; }

    /* 版本：缺省按 1。将来协议改了，老程序要能把新块整块忽略，
       而不是按自己那套理解跑一半 */
    if (data && typeof data === 'object' && !Array.isArray(data) && data.v != null) {
      const v = Number(data.v);
      if (isFinite(v) && v > 1) return { actions: [], err: '', skip: 'v' + v };
    }

    let list;
    if (Array.isArray(data)) list = data;
    else if (data && typeof data === 'object') {
      if (Array.isArray(data.actions)) list = data.actions;
      else if (data.actions && typeof data.actions === 'object') list = [data.actions];
      else if (data.type) list = [data];              /* 单个动作对象的简写 */
      else list = [];
    } else list = [];

    const actions = [];
    list.forEach(x => {
      if (!x || typeof x !== 'object') return;
      const t = cbType(x.type);
      if (t === 'msg') {
        const text = String(x.text != null ? x.text : (x.message != null ? x.message : ''));
        if (!text.trim()) return;                     /* 空文本不弹空框 */
        actions.push({
          kind: 'msg',
          level: cbLevel(x.level),
          title: x.title == null ? '' : String(x.title).slice(0, CB_TITLE_MAX),
          text: text.slice(0, CB_TEXT_MAX),
          timeout: Math.max(0, Math.min(600, Number(x.timeout) || 0))
        });
      } else if (t === 'run') {
        const id = String(x.id != null ? x.id : (x.cmd != null ? x.cmd : '')).trim();
        if (!id) return;
        const a = { kind: 'run', id: id };
        /* 运行时参数：args 是"你会手打的那串"，params 是按名字给值。
           两者可以一起用（params 覆盖同名的那一份）。内容先原样收着 ——
           {{…}} 要等拿到响应正文才填，见 cbFill。 */
        const raw = (x.args != null) ? x.args : ((x.argv != null) ? x.argv : x.arguments);
        if (Array.isArray(raw))
          a.args = raw.map(v => (v == null ? '' : String(v)));
        else if (raw != null && raw !== '')
          a.args = String(raw);
        if (x.params && typeof x.params === 'object' && !Array.isArray(x.params)) {
          a.params = {};
          Object.keys(x.params).forEach(k => {
            const v = x.params[k];
            if (v == null) return;
            /* 给对象/数组就按 JSON 传 —— "[object Object]" 进了命令行毫无用处 */
            a.params[k] = (typeof v === 'object') ? JSON.stringify(v) : String(v);
          });
        }
        actions.push(a);
      }
    });
    return { actions: actions, err: '' };
  }

  /* ---- 动作里的模板：执行前用「响应内容」填一遍 ----------------------------

     和条目自己的 {{参数}} 是两层，别混：
       条目那一层 —— 值来自"这次运行时给了什么参数"（applyParams）
       这一层     —— 值来自"远端这次返回了什么"（cbFill，只作用于回调动作）

       {{body.a.b}}   响应正文按 JSON 解析后取值（点号路径；数组用 .0 或 [0]）
       {{body}}       正文原文（可能已被 400KB 截断）
       {{status}}     HTTP 状态码      {{ms}} 耗时毫秒      {{error}} 传输层错误
       {{from.id}}    {{from.name}}   触发这条回调的条目
       {{{{  }}}}     转义，输出字面 {{  }}

     用 body. 前缀而不是直接 {{a.b}}：正文里出现 status / ms 这类同名字段是常事，
     混在一个命名空间里，迟早会"填进去的是 HTTP 状态码，你以为填的是业务字段"。
     取不到的变量按空串处理并记日志 —— 静默变空串是最难查的一种。 */
  function cbValue(ctx, key) {
    const k = String(key);
    if (k === 'body') return ctx.raw;
    if (k === 'status') return String(ctx.status | 0);
    if (k === 'ms') return String(ctx.ms | 0);
    if (k === 'error') return String(ctx.error || '');
    if (k === 'from.id') return String((ctx.from && ctx.from.id) || '');
    if (k === 'from.name') return String((ctx.from && ctx.from.name) || '');
    if (k.indexOf('body.') === 0) return cbPick(ctx.body, k.slice(5));
    return null;
  }

  /* 点号路径取值：body.data.list[0].path 和 body.data.list.0.path 都认。
     走到对象/数组就 JSON.stringify —— 拼进命令行时至少还是完整的 JSON 片段，
     比 "[object Object]" 有用。 */
  function cbPick(root, path) {
    if (root == null) return null;
    const parts = String(path).replace(/\[(\d+)\]/g, '.$1').split('.');
    let cur = root;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (!p) continue;
      if (cur == null || typeof cur !== 'object') return null;
      cur = cur[p];
    }
    if (cur == null) return null;
    if (typeof cur === 'object') {
      try { return JSON.stringify(cur); } catch (e) { return null; }
    }
    return String(cur);
  }

  /* 文本参数里表达"一个包含空格的值"只有加引号这一条路。splitQuoted 没有转义，
     值本身带引号就没法保真 —— 那种情况交给 params（按名字给值，不走切分）。 */
  function cbQuoteArg(v) {
    const s = String(v == null ? '' : v);
    if (!s) return '';
    if (!/\s/.test(s)) return s;
    if (/["']/.test(s)) return s;
    return '"' + s + '"';
  }

  function cbFill(v, ctx, opts) {
    if (typeof v !== 'string') return v;
    return v.replace(CB_TPL_RE, (m, key) => {
      if (m === '{{{{') return '{{';
      if (m === '}}}}') return '}}';
      const val = cbValue(ctx, key);
      if (val == null) {
        if (ctx.miss.indexOf(key) < 0) ctx.miss.push(key);
        return '';
      }
      if (!opts || !opts.quote) return val;
      return cbQuoteArg(val);
    });
  }

  /* 动作 → 真正交给 launch() 的运行时参数。
       text   —— 等价于用户手打的那串（args，数组形式逐项加引号）
       preset —— 按名字给的值（params）；条目声明了 params 时优先走它 */
  function cbActionArgs(a, ctx) {
    let text = '';
    if (Array.isArray(a.args)) {
      text = a.args.map(v => cbQuoteArg(cbFill(v, ctx))).filter(x => x !== '').join(' ');
    } else if (typeof a.args === 'string') {
      text = cbFill(a.args, ctx, { quote: true });
    }
    let preset = null;
    if (a.params) {
      preset = {};
      Object.keys(a.params).forEach(k => { preset[k] = cbFill(a.params[k], ctx); });
    }
    return { text: text, preset: preset };
  }

  /* 按 id 找条目。先精确、再忽略大小写 —— 配置里的 id 都是小写，
     远端写 "Notepad" 不该变成"没找到"。停用的条目不在 state.all 里，
     所以这里天然调不到（和 ql run 一致）。 */
  function cbFindItem(id) {
    const want = String(id == null ? '' : id).trim();
    if (!want) return null;
    let hit = null;
    state.all.forEach(it => { if (!hit && String(it.id) === want) hit = it; });
    if (hit) return hit;
    const low = want.toLowerCase();
    state.all.forEach(it => { if (!hit && String(it.id).toLowerCase() === low) hit = it; });
    return hit;
  }

  /* 纯函数：动作列表 + 链 + 配置 → 执行计划。副作用留给 cbDispatch，
     这样"什么时候该拒"能单独测（见 tests/callback.test.js）。 */
  function cbPlan(actions, ctx) {
    const cfg = ctx.cfg;
    const path = (ctx.chain && Array.isArray(ctx.chain.path)) ? ctx.chain.path.slice() : [];
    /* 白名单按小写比：配置是手写的，别让一个大小写差异把命令悄悄挡掉 */
    const allow = (cfg.allow || []).map(x => String(x).toLowerCase());
    const out = [];
    actions.slice(0, cfg.max).forEach(a => {
      if (a.kind === 'msg') { out.push(a); return; }

      if (allow.length && allow.indexOf(String(a.id).toLowerCase()) < 0) {
        out.push({ kind: 'skip', why: 'allow', id: a.id });
        return;
      }
      const item = ctx.find(a.id);
      if (!item) {
        out.push({ kind: 'skip', why: 'not-found', id: a.id });
        return;
      }
      const low = String(item.id).toLowerCase();
      if (path.some(x => String(x).toLowerCase() === low)) {
        out.push({ kind: 'skip', why: 'loop', id: item.id, path: path.concat([item.id]) });
        return;
      }
      if (path.length >= cfg.maxDepth) {
        out.push({ kind: 'skip', why: 'depth', id: item.id, path: path });
        return;
      }
      out.push({
        kind: 'run',
        item: item,
        args: a.args,            /* 原样带过去：{{…}} 要等拿到响应正文才填 */
        params: a.params,
        /* quiet 一路带下去：定时任务触发的链，第三跳也不该半夜弹框 */
        chain: {
          path: path.concat([item.id]),
          depth: path.length,
          quiet: !!(ctx.chain && ctx.chain.quiet)
        }
      });
    });
    return out;
  }

  function cbWhy(step) {
    if (step.why === 'allow') return '不在 callback.allow 白名单里';
    if (step.why === 'not-found') return 'config.json 里没有这个 id';
    if (step.why === 'loop') return '环已阻断（' + step.path.join('→') + '）';
    if (step.why === 'depth') return '链深已达上限 ' + step.path.length;
    return step.why;
  }

  function cbOneLine(s, max) {
    const t = String(s).replace(/\r/g, ' ').replace(/\n/g, ' / ').replace(/\t/g, ' ');
    return t.length > (max || 80) ? t.slice(0, max || 80) + '…' : t;
  }

  /* 响应上下文：动作里的模板从这里取值。正文不是 JSON 不算错 —— 有些接口本来
     就返回纯文本，这时只有 {{body}} / {{status}} 之类可用，{{body.x}} 一律空串
     并记日志（静默变空串比报错难查得多）。 */
  function cbSubstCtx(msg, pend) {
    let body = null;
    try { body = JSON.parse((msg && msg.body) || ''); } catch (e) { body = null; }
    return {
      body: body,
      raw: (msg && msg.body) || '',
      status: (msg && msg.status) | 0,
      ms: (msg && msg.ms) | 0,
      error: (msg && msg.error) || '',
      from: (pend && pend.item) || null,
      truncated: !!(msg && msg.truncated),
      miss: []
    };
  }

  function cbDispatch(raw, pend, msg) {
    const cfg = cbCfg();
    if (!cfg.enabled) return;

    const p = cbParse(raw);
    if (p.skip) { cbLog('协议版本 ' + p.skip + ' 不认识，整块忽略'); return; }
    if (p.err) { cbLog('解析失败，已忽略：' + p.err); return; }
    if (!p.actions.length) return;

    const chain = (pend && pend.chain) || { path: [], depth: 0, quiet: !!(pend && pend.quiet) };
    const plan = cbPlan(p.actions, { cfg: cfg, chain: chain, find: cbFindItem });
    /* "有没有人在看"取自链，不是取自这次请求的 quiet —— 链上的请求一律 quiet
       （不占结果面板），但人工点出来的那条链仍然该弹提示框 */
    const quiet = !!chain.quiet;
    const tag = (pend && pend.item ? pend.item.id : '?') + ' / ' + ((msg && msg.id) || '?');

    /* 副作用推到下一拍再执行：onHttpResult 后面还要给命令行回执（cli-result），
       先把回执送出去。消息框是模态的，不推这一下，`ql run x --wait` 就得等用户
       点了确定才拿到结果 —— "请求成功没成功"和"要不要弹个框"本来就不该互相堵。 */
    setTimeout(() => {
      try {
        const ctx = cbSubstCtx(msg, pend);

        if (p.actions.length > cfg.max)
          cbLog('动作数超过上限 ' + cfg.max + '，只执行前 ' + cfg.max + ' 个（' + tag + '）');
        if (ctx.truncated && p.actions.some(a => a.kind === 'run' && a.args))
          cbLog('响应正文已截断，{{body.…}} 可能取不到值（' + tag + '）');

        plan.forEach(step => {
          if (step.kind === 'skip') {
            cbLog('跳过 ' + step.id + '：' + cbWhy(step) + '（' + tag + '）');
            return;
          }
          if (step.kind === 'msg') {
            const text = cbFill(step.text, ctx).slice(0, CB_TEXT_MAX);
            const title = cbFill(step.title, ctx).slice(0, CB_TITLE_MAX);
            if (!text.trim()) {
              cbLog('消息框正文填完是空的，跳过（' + tag + '）');
              return;
            }
            post({
              type: 'cb-msg',
              level: step.level,
              title: title,
              text: text,
              timeout: step.timeout,
              /* 定时链路默认不弹模态框：半夜挂一个没人关的对话框是最糟的"成功" */
              quiet: (quiet && cfg.onQuiet !== 'popup') ? 1 : 0,
              /* 用哪套弹窗由这里定：AHK 不解析 JSON，config.json 只在这边读一次 */
              popup: cfg.popup
            });
            cbLog('消息框 ' + step.level + '：' + cbOneLine(text) + '（' + tag + '）');
            return;
          }

          const w = cbActionArgs(step, ctx);
          const decl = step.item.params || [];
          if (w.preset) {
            if (!decl.length) {
              /* 条目没声明 params：按名字给的值无处安放，按顺序当文本参数用 ——
                 丢掉比按顺序追加更让人意外。日志里说清楚，别让人以为按名字生效了。 */
              const extra = Object.keys(w.preset)
                .map(k => cbQuoteArg(w.preset[k])).filter(x => x !== '').join(' ');
              if (extra) w.text = (w.text ? w.text + ' ' : '') + extra;
              cbLog(step.item.id + ' 没有声明 params，params 按顺序当文本参数（' + tag + '）');
              w.preset = null;
            } else {
              const known = decl.map(x => x.name);
              const unknown = Object.keys(w.preset).filter(k => known.indexOf(k) < 0);
              if (unknown.length)
                cbLog(step.item.id + ' 没声明参数 ' + unknown.join('、') + '，已忽略（' + tag + '）');
            }
          }

          cbLog('执行 ' + step.item.id
            + '（链 ' + step.chain.path.join('→')
            + (w.text ? '，args=' + cbOneLine(w.text, 60) : '') + '）');
          launch(step.item, w.text, {
            quiet: true, cb: true, chain: step.chain, preset: w.preset
          });
        });

        if (ctx.miss.length)
          cbLog('模板变量取不到值（按空串处理）：' + ctx.miss.join('、') + '（' + tag + '）');
      } catch (e) {
        cbLog('执行回调失败：' + ((e && e.message) || e));
      }
    }, 0);
  }

  /* ---------------------------------------------------------- Download */

  function runDownload(item, cli, quiet) {
    const id = 'd' + (++state.reqSeq).toString(36) + '-' + Date.now().toString(36);
    state.pending.set(id, { item: item, kind: 'download', cli: !!cli, quiet: !!quiet });

    if (!quiet) {
      state.result = {
        id: id, item: item, loading: true, ok: true, download: true,
        status: 0, ms: 0, error: '', url: buildUrl(item),
        file: '', name: '', size: 0, skipped: 0, backup: '', view: 'body'
      };
      renderResult();
    }

    if (!HAS_BRIDGE) {
      if (quiet) { state.pending.delete(id); return; }
      setTimeout(() => {
        state.pending.delete(id);
        state.result = Object.assign({}, state.result, {
          loading: false, status: 200, ms: 186, size: 20480,
          file: 'C:\\Users\\你\\Downloads\\示例文件.txt'
        });
        renderResult();
      }, 320);
      return;
    }

    post({
      type: 'download',
      id: id,
      url: buildUrl(item),
      headers: headerLines(item),
      savePath: item.savePath || '',
      fileName: item.fileName || '',
      timeout: item.timeout,
      onExists: item.onExists,
      backup: item.backup ? 1 : 0,
      reload: item.reload ? 1 : 0,
      bindIp: item.bindIp || '',
      resolve: item.resolve || []
    });
  }

  function onDownloadResult(msg) {
    /* 「拉取在线配置」不挂在结果面板上，只用 toast 报告 */
    if (msg.purpose === 'pull-config') {
      if (msg.ok) {
        toast('配置已拉取并重载' + (msg.backup ? '（原文件已备份为 config.json.bak）' : ''), 3600);
      } else {
        toast('拉取失败：' + (msg.error || '未知错误'), 4200);
      }
      return;
    }

    const pend = state.pending.get(msg.id);
    state.pending.delete(msg.id);
    const wasCli = !!(pend && pend.cli);
    if (pend && pend.quiet) {
      cliDone(msg.ok ? 0 : 4, msg.ok
        ? ((msg.skipped ? '文件已存在，已跳过：' : '已下载：') + (msg.file || ''))
        : ('下载失败：' + (msg.error || '未知错误')));
      return;
    }
    if (!state.result || state.result.id !== msg.id) {
      if (wasCli) cliDone(4, '结果面板已被关闭，取不到这次下载的结果');
      return;
    }

    state.result = Object.assign({}, state.result, {
      loading: false,
      ok: !!msg.ok,
      status: msg.status | 0,
      ms: msg.ms | 0,
      error: msg.error || '',
      file: msg.file || '',
      name: msg.name || '',
      size: msg.size | 0,
      skipped: msg.skipped | 0,
      backup: msg.backup || ''
    });
    renderResult();

    if (wasCli) {
      cliDone(msg.ok ? 0 : 4, msg.ok
        ? ((msg.skipped ? '文件已存在，已跳过：' : '已下载：') + (msg.file || ''))
        : ('下载失败：' + (msg.error || '未知错误')));
      return;
    }

    if (msg.ok) {
      toast(msg.skipped ? '文件已存在，已跳过' : ('已下载：' + baseName(msg.file || '')), 2600);
    } else {
      toast('下载失败：' + (msg.error || '未知错误'), 4000);
    }
  }

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }

  function downloadSummary(res) {
    if (res.loading) return '正在下载…';
    if (!res.ok) return netErrorText(res);
    if (res.skipped) return '文件已存在，按「跳过」处理：\n' + res.file;
    const lines = ['已保存：' + (res.file || '(未知路径)')];
    if (res.size) lines.push('大小：' + fmtBytes(res.size));
    if (res.ms) lines.push('用时：' + res.ms + ' ms');
    if (res.backup) lines.push('原文件已备份：' + res.backup);
    return lines.join('\n');
  }

  /* ---------------------------------------------------------- 本地 JSON

     数据不走网络：AHK 直接读文件、直接回执，所以这里没有超时、没有轮询，
     pending 只是为了让"结果面板已关掉"这种情况还能给命令行一个回执。
     回执字段和 http-result 同形，下面 renderResult 那一整套（JSON 树、Ctrl+F、
     jsonPath 提取、字段复制）原样复用，唯一的分叉是 isFile 那几个文案。 */

  function runLocalJson(item, cli, quiet) {
    const id = 'j' + (++state.reqSeq).toString(36) + '-' + Date.now().toString(36);
    state.pending.set(id, { item: item, kind: 'jsonfile', cli: !!cli, quiet: !!quiet });

    if (!quiet) {
      state.result = {
        id: id, item: item, loading: true, ok: true, file: true,
        status: 0, ms: 0, size: 0, path: item.target || '', format: '',
        body: '', error: '', truncated: 0, view: 'body'
      };
      renderResult();
    }

    if (!HAS_BRIDGE) {
      /* 浏览器预览：给一份假文件内容，方便调样式 */
      if (quiet) { state.pending.delete(id); return; }
      setTimeout(() => {
        state.pending.delete(id);
        state.result = Object.assign({}, state.result, {
          loading: false, ms: 3, size: 512,
          path: 'C:\\示例\\data.json', body: DEMO_RESPONSE
        });
        renderResult();
      }, 200);
      return;
    }

    post({ type: 'readjson', id: id, path: item.target || '' });
  }

  function onJsonFileResult(msg) {
    const pend = state.pending.get(msg.id);
    state.pending.delete(msg.id);
    const wasCli = !!(pend && pend.cli);

    const line = msg.ok
      ? ('已读取 ' + (msg.size ? fmtBytes(msg.size) : '') + (msg.ms ? ' · ' + msg.ms + 'ms' : ''))
      : ('读取失败：' + (msg.error || '未知错误'));

    if (pend && pend.quiet) { cliDone(msg.ok ? 0 : 4, line); return; }
    if (!state.result || state.result.id !== msg.id) {
      if (wasCli) cliDone(4, '结果面板已被关闭，取不到这次读取的结果');
      return;
    }

    state.result = Object.assign({}, state.result, {
      loading: false,
      ok: !!msg.ok,
      ms: msg.ms | 0,
      size: msg.size | 0,
      path: msg.path || state.result.path,
      format: msg.format || state.result.format || '',
      body: msg.body || '',
      error: msg.error || '',
      truncated: msg.truncated | 0
    });
    renderResult();

    if (wasCli) cliDone(msg.ok ? 0 : 4, line);
  }

  /* 手动刷新：重新读一遍同一个文件。不做自动刷新 —— 那是"盯着看"的场景，
     不是"翻一下"的场景，而且会让这个类型和 webhook 的行为分叉。 */
  function refreshResult() {
    const res = state.result;
    if (!res || !res.file || res.loading) return;
    runLocalJson(res.item, false, false);
  }

  /* ---------------------------------------------------------- 结果分析 */

  /* 支持 data.items[0].name / $.data.total / data.rows[2] 这几种写法 */
  function getByPath(obj, path) {
    const p = String(path == null ? '' : path).trim();
    if (!p || p === '$') return { ok: true, value: obj };

    const body = p.replace(/^\$?\.?/, '').replace(/\[(\d+)\]/g, '.$1');
    const steps = body.split('.').filter(s => s !== '');
    let cur = obj;

    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (cur == null) return { ok: false, error: `走到 "${s}" 时上一级是空值` };
      if (Array.isArray(cur)) {
        const n = Number(s);
        if (!Number.isInteger(n) || n < 0 || n >= cur.length)
          return { ok: false, error: `数组下标 ${s} 越界（长度 ${cur.length}）` };
        cur = cur[n];
      } else if (typeof cur === 'object') {
        if (!(s in cur)) return { ok: false, error: `没有字段 "${s}"` };
        cur = cur[s];
      } else {
        return { ok: false, error: `"${s}" 处不是对象或数组` };
      }
    }
    return { ok: true, value: cur };
  }

  /* ---------------------------------------------------------- 结构化数据解析

     本地配置文件有三种语法，解析器各不相同，但**解析完都是普通对象/数组** ——
     所以下面那套 JSON 树、Ctrl+F、jsonPath 提取可以一行不改地复用。
     用哪个解析器按扩展名决定（由 AHK 判、跟着回执的 format 走），不从内容猜：
     YAML 几乎能把任何文本解析成"一个标量"，猜错的代价是纯文本文件被当成
     "只有一个字符串的 YAML"，比不解析更让人困惑。 */

  const FORMAT_LABEL = { json: 'JSON', yaml: 'YAML', toml: 'TOML' };

  /* 解析器交出来的是"活对象"，和 JSON.parse 的结果不完全一样，直接丢给 jsonRows 会出事：
       - TOML 的日期是 Date，jsonRows 把它当对象、Object.keys 为空 → 画成 {}
       - YAML 的锚点能造出真正的循环引用（a: &x {self: *x}），jsonRows 是纯递归，会爆栈
     统一在这里转成纯 JSON 值的形状。用"递归栈"而不是全局 seen 集合：
     同一个锚点被引用两次是合法的（两份副本各自展开），只有自己嵌自己才算环。 */
  function plainData(root, maxDepth) {
    const limit = maxDepth || 200;
    const stack = new Set();
    /* 用 toString 认类型而不是 instanceof：解析器和页面若不在同一个 realm
       （测试沙箱、将来的 iframe/worker），instanceof 会全线返回 false，
       Date 就被当成普通对象画成 {} —— 这类失败静默且难查。 */
    const tagOf = v => Object.prototype.toString.call(v);

    function walk(v, depth) {
      if (v === null || typeof v !== 'object') return v;
      if (depth > limit) return '…（嵌套超过 ' + limit + ' 层，已省略）';
      if (stack.has(v)) return '（循环引用）';

      let t = tagOf(v);
      if (t === '[object Date]')
        return isNaN(v.getTime()) ? String(v) : v.toISOString();
      if (t === '[object Map]') { v = Array.from(v.entries()); t = tagOf(v); }   /* YAML 的 !!omap */
      else if (t === '[object Set]') { v = Array.from(v); t = tagOf(v); }        /* YAML 的 !!set */
      /* 认不出的宿主对象（Uint8Array 之类）别画成 {} 骗人 */
      if (t !== '[object Object]' && t !== '[object Array]') return String(v);

      let out;
      stack.add(v);
      if (t === '[object Array]') {
        out = v.map(x => walk(x, depth + 1));
      } else {
        out = {};
        for (const k of Object.keys(v)) out[k] = walk(v[k], depth + 1);
      }
      stack.delete(v);
      return out;
    }

    return walk(root, 0);
  }

  /* 返回 { value, docs, multi, empty } —— docs > 1 表示 YAML 的多文档（--- 分隔）。 */
  function parseStructured(body, fmt) {
    if (fmt === 'yaml') {
      if (!window.jsyaml) throw new Error('YAML 解析器没加载（ui/vendor/js-yaml.min.js）');
      /* 用 loadAll 而不是 load：空文件 load() 会抛「input is empty」，可空配置是正常的
         （空 YAML 很常见，注释掉全部内容就长这样）；多文档也只有 loadAll 拿得到。 */
      const docs = window.jsyaml.loadAll(body) || [];
      if (!docs.length || (docs.length === 1 && docs[0] === undefined))
        return { value: null, docs: 0, empty: true };
      if (docs.length === 1) return { value: plainData(docs[0]), docs: 1 };
      return { value: plainData(docs), docs: docs.length, multi: true };
    }
    if (fmt === 'toml') {
      if (!window.smolToml) throw new Error('TOML 解析器没加载（ui/vendor/smol-toml.js）');
      return { value: plainData(window.smolToml.parse(body)), docs: 1 };
    }
    /* JSON 不走 plainData：JSON.parse 出来的本来就没有 Date / 循环引用，
       而这一趟深拷贝对几 MB 的响应是白花的开销。 */
    return { value: JSON.parse(body), docs: 1 };
  }

  /* 解析失败要说人话。YAML / TOML 的报错都带行列，比 JSON 那个
     "Unexpected token } in JSON at position 42" 有用得多，得把位置抠出来。 */
  function describeParseError(e, fmt, body) {
    const full = String((e && (e.reason || e.message)) || e || '解析失败');
    const msg = full.split('\n')[0].replace(/^Invalid TOML document:\s*/, '');
    let line = 0, col = 0;

    if (fmt === 'yaml' && e && e.mark) {
      line = (e.mark.line | 0) + 1;          /* js-yaml 的 mark 是 0 基 */
      col = (e.mark.column | 0) + 1;
    } else if (fmt === 'toml' && e && e.line) {
      line = e.line | 0;                     /* smol-toml 已经是 1 基 */
      col = (e.column | 0) || 0;
    } else {
      /* JSON.parse 只有 position（字符下标），换算成行列；换不出来就只说"语法有误" */
      const m = /position (\d+)/.exec(full);
      if (m) {
        const head = String(body || '').slice(0, m[1] | 0).split('\n');
        line = head.length;
        col = head[head.length - 1].length + 1;
      }
    }
    return line ? (msg + '（第 ' + line + ' 行' + (col ? '第 ' + col + ' 列' : '') + '）') : msg;
  }

  function analyzeResult(res) {
    const out = {
      format: '', isData: false, data: null, hasPath: false, extracted: undefined
      , pathError: '', parseError: '', docs: 0, multi: false, empty: false
    };
    /* 本地文件的格式跟着 AHK 回执走；网络响应没有这个字段，一律按 JSON */
    const fmt = (res && res.file && res.format) ? res.format : 'json';
    out.format = fmt;
    /* 读到了但正文是空的（空文件 / 空响应）—— 不算解析失败，别弹错 */
    if (!res || !res.body) { out.empty = true; return out; }

    let got;
    try {
      got = parseStructured(res.body, fmt);
    } catch (e) {
      /* 不认识的扩展名（.txt / .log / 无扩展名）试一把 JSON 失败，不算"解析失败"：
         用户本来就没说它是 JSON，报语法错只会让人以为文件坏了。
         只有扩展名明确写着 json/yaml/toml 的，坏了才值得指出坏在哪一行。 */
      if (fmt !== 'text') out.parseError = describeParseError(e, fmt, res.body);
      return out;
    }

    out.isData = true;
    out.docs = got.docs || 1;
    out.multi = !!got.multi;
    out.empty = !!got.empty;
    out.data = got.value;

    const path = res.item && res.item.jsonPath;
    if (path) {
      out.hasPath = true;
      const r = getByPath(out.data, path);
      if (r.ok) out.extracted = r.value;
      else out.pathError = r.error;
    }
    return out;
  }

  function prettyValue(v) {
    if (typeof v === 'string') return v;
    try { return JSON.stringify(v, null, 2); } catch (e) { return String(v); }
  }

  /* ---------------------------------------------------------- JSON 树

     大响应不折叠就是灾难：一屏几千行，想看清楚"这个字段属于哪个对象"只能靠
     缩进数空格。这里把 JSON 拍成行模型，再渲染成可折叠的树 —— 点行首三角
     折叠、悬停行尾复制单个字段、Ctrl+F 在面板里搜。

     拍平这一步是纯函数（jsonRows），node 侧用例可以直接跑；渲染只负责把行
     变成 DOM。两边不各写一套，改坏一个地方用例会立刻报。
     ---------------------------------------------------------- */

  const JSON_TREE_MAX = 8000;      /* 超过这么多行就不建树：几万个 div 会把面板拖死 */
  const JSON_AUTO_LINES = 60;      /* 少于这么多行就全展开，省得用户还要一个个点 */
  const JSON_AUTO_DEPTH = 2;       /* 否则只展开前两层 */
  const JSON_STR_MAX = 2000;       /* 单个字符串的显示上限（完整值仍能复制、能搜到） */

  /* 把任意 JSON 值拍成行。每行：
       { depth, kind:'open'|'close'|'val', key, v, path, count, isArr, trailing, empty }
     kind='open' 一定有一个 depth 相同的 kind='close' 与它配对。 */
  function jsonRows(root, maxRows) {
    const limit = maxRows || JSON_TREE_MAX;
    const rows = [];
    let truncated = false;

    /* 每一次落行都过这道闸：上限是"最多画这么多行"，不是"大概这么多"。
       超了就停在那里（模型可能缺收尾括号，但调用方会看到 truncated 退回纯文本）。 */
    function put(row) {
      if (rows.length >= limit) { truncated = true; return false; }
      rows.push(row);
      return true;
    }

    function walk(v, key, depth, path, trailing) {
      if (truncated) return;
      if (v !== null && typeof v === 'object') {
        const isArr = Array.isArray(v);
        const keys = isArr ? null : Object.keys(v);
        const n = isArr ? v.length : keys.length;
        if (!n) {
          /* 空对象/空数组不占三行 —— 单行 { } 更好读，也少两个可折叠节点 */
          put({ depth: depth, kind: 'val', key: key, v: v, path: path
            , empty: isArr ? 'arr' : 'obj', trailing: trailing });
          return;
        }
        if (!put({ depth: depth, kind: 'open', key: key, v: v, path: path
          , count: n, isArr: isArr }))
          return;
        for (let i = 0; i < n; i++) {
          const k = isArr ? i : keys[i];
          walk(v[k], isArr ? null : k, depth + 1
            , path + (isArr ? '[' + i + ']' : keySeg(keys[i])), i !== n - 1);
          if (truncated) return;
        }
        put({ depth: depth, kind: 'close', path: path, isArr: isArr, trailing: trailing });
        return;
      }
      put({ depth: depth, kind: 'val', key: key, v: v, path: path, trailing: trailing });
    }

    walk(root, null, 0, '$', false);
    return { rows: rows, truncated: truncated };
  }

  /* 路径里的一段：普通键名写 .key，带点/括号的写 ["..."]（跟 JSONPath 的习惯一致）。
     路径只用于 data 属性和调试，复制时用的是行里存的原值。 */
  function keySeg(k) {
    return /^[^.[\]]+$/.test(k) ? '.' + k : '[' + JSON.stringify(k) + ']';
  }

  function jsonValText(v) {
    if (typeof v === 'string') return v;
    if (v === null) return 'null';
    if (typeof v === 'object') { try { return JSON.stringify(v) || ''; } catch (e) { return ''; } }
    return String(v);
  }

  function jsonCaret(onToggle) {
    const s = document.createElement('span');
    s.className = 'jcaret';
    if (onToggle) {
      s.textContent = '▾';
      s.title = '折叠 / 展开';
      s.addEventListener('click', e => { e.stopPropagation(); onToggle(); });
    } else {
      s.classList.add('jcaret-none');          /* 没有子节点也要占位，缩进才对得齐 */
    }
    return s;
  }

  function jsonKey(k) {
    const f = document.createDocumentFragment();
    const a = document.createElement('span');
    a.className = 'jt-key';
    a.textContent = JSON.stringify(k);
    const b = document.createElement('span');
    b.className = 'jt-p';
    b.textContent = ': ';
    f.append(a, b);
    return f;
  }

  function jsonPunct(t) {
    const s = document.createElement('span');
    s.className = 'jt-p';
    s.textContent = t;
    return s;
  }

  function jsonBrace(t) {
    const s = document.createElement('span');
    s.className = 'jt-brace';
    s.textContent = t;
    return s;
  }

  function jsonScalar(v) {
    const s = document.createElement('span');
    if (typeof v === 'string') {
      s.className = 'jt-str';
      s.textContent = JSON.stringify(v);
      /* 超长字符串（base64、内嵌 HTML）只截断显示；完整值仍在行模型里，
         复制和搜索拿到的都是原文 */
      if (s.textContent.length > JSON_STR_MAX)
        s.textContent = s.textContent.slice(0, JSON_STR_MAX) + '…';
    } else if (typeof v === 'number') {
      s.className = 'jt-num';
      s.textContent = String(v);
    } else if (typeof v === 'boolean' || v === null) {
      s.className = 'jt-lit';
      s.textContent = String(v);
    } else {
      s.className = 'jt-str';
      s.textContent = String(v);
    }
    return s;
  }

  function jsonCopyBtn(v, label) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'jcopy';
    b.textContent = '⧉';
    b.title = (label == null) ? '复制这个值' : '复制「' + label + '」的值';
    b.addEventListener('click', e => {
      e.stopPropagation();
      const text = (typeof v === 'string') ? v : JSON.stringify(v, null, 2);
      copyText(text == null ? '' : text, label == null ? '已复制值' : '已复制「' + label + '」');
    });
    return b;
  }

  /* 行模型 -> DOM。nest 一层 .jnode（行 + 子容器 + 收尾括号），折叠就是给它加
     .collapsed —— 子树和收尾括号一起藏起来，首行显示成 {...} 3 项。 */
  function renderJsonTree(host, rows) {
    host.textContent = '';
    const root = document.createElement('div');
    root.className = 'jroot';
    host.appendChild(root);

    const stack = [];
    const autoAll = rows.length <= JSON_AUTO_LINES;
    let parent = root;

    for (const r of rows) {
      if (r.kind === 'close') {
        const top = stack.pop();
        if (top) {
          top.close.appendChild(jsonBrace(r.isArr ? ']' : '}'));
          if (r.trailing) top.close.appendChild(jsonPunct(','));
          parent = stack.length ? stack[stack.length - 1].body : root;
        }
        continue;
      }

      const line = document.createElement('div');
      line.className = 'jline';
      line.style.setProperty('--d', r.depth);
      line.dataset.path = r.path;

      if (r.kind === 'val') {
        line.appendChild(jsonCaret(null));
        if (r.key != null) line.appendChild(jsonKey(r.key));
        if (r.empty) {
          line.appendChild(jsonBrace(r.empty === 'arr' ? '[ ]' : '{ }'));
          if (r.trailing) line.appendChild(jsonPunct(','));
        } else {
          line.appendChild(jsonScalar(r.v));
          if (r.trailing) line.appendChild(jsonPunct(','));
        }
        line.__txt = (r.key == null ? '' : r.key) + ' ' + jsonValText(r.v);
        line.appendChild(jsonCopyBtn(r.v, r.key));
        parent.appendChild(line);
        continue;
      }

      /* kind = open */
      const node = document.createElement('div');
      node.className = 'jnode';

      line.appendChild(jsonCaret(() => node.classList.toggle('collapsed')));
      if (r.key != null) line.appendChild(jsonKey(r.key));
      line.appendChild(jsonBrace(r.isArr ? '[' : '{'));
      const sum = document.createElement('span');
      sum.className = 'jsum';
      sum.textContent = r.isArr ? (r.count + ' 项') : (r.count + ' 个字段');
      line.appendChild(sum);
      line.__txt = (r.key == null ? '' : r.key);
      line.appendChild(jsonCopyBtn(r.v, r.key));
      node.appendChild(line);

      const body = document.createElement('div');
      body.className = 'jchildren';
      node.appendChild(body);

      const close = document.createElement('div');
      close.className = 'jline jline-close';
      close.style.setProperty('--d', r.depth);
      node.appendChild(close);

      if (!autoAll && r.depth >= JSON_AUTO_DEPTH)
        node.classList.add('collapsed');

      parent.appendChild(node);
      stack.push({ node: node, body: body, close: close });
      parent = body;
    }
    return rows;
  }

  /* 全展开 / 全折叠。折叠时**保留最外层不动**：连根一起收起来就只剩一行
     「{ 57 个字段 }」，那不是折叠、是把内容藏了 —— 用户想看的是顶层有哪些字段。 */
  function jsonSetAll(open) {
    if (!els.rJson) return;
    const nodes = els.rJson.querySelectorAll('.jnode');
    for (const n of nodes) {
      const isTop = !!(n.parentElement && n.parentElement.classList.contains('jroot'));
      n.classList.toggle('collapsed', !open && !isTop);
    }
  }

  /* ---------------------------------------------------------- 面板内搜索 */

  const jview = { hits: [], idx: -1, q: '' };

  function updateFindCount() {
    if (!els.rFindCount) return;
    const n = jview.hits.length;
    els.rFindCount.textContent = !jview.q ? ''
      : (n ? (jview.idx + 1) + ' / ' + n : '没有匹配');
    els.rFindCount.classList.toggle('none', !!jview.q && !n);
  }

  /* 命中行的祖先全展开 —— 否则搜到了却看不见 */
  function findReveal(el) {
    let p = el.parentElement;
    while (p && p !== els.rJson) {
      if (p.classList.contains('jnode'))
        p.classList.remove('collapsed');
      p = p.parentElement;
    }
  }

  function jsonFindGo(i) {
    if (!jview.hits.length) return;
    jview.idx = ((i % jview.hits.length) + jview.hits.length) % jview.hits.length;
    jview.hits.forEach((el, n) => el.classList.toggle('hit-cur', n === jview.idx));
    const el = jview.hits[jview.idx];
    /* 先展开再滚，否则 scrollIntoView 拿到的是隐藏元素的位置（会滚到 0） */
    findReveal(el);
    el.scrollIntoView({ block: 'center' });
    updateFindCount();
  }

  function jsonFind(q) {
    jview.q = String(q == null ? '' : q).trim().toLowerCase();
    jview.hits.forEach(el => el.classList.remove('hit', 'hit-cur'));
    jview.hits = [];
    jview.idx = -1;
    if (!jview.q || !els.rJson) { updateFindCount(); return; }

    const lines = els.rJson.querySelectorAll('.jline');
    for (let i = 0; i < lines.length; i++) {
      const el = lines[i];
      /* __txt 是完整文本（长字符串没截断过），所以搜索能命中被截断的那部分 */
      const t = (el.__txt != null ? el.__txt : el.textContent) || '';
      if (t.toLowerCase().indexOf(jview.q) >= 0) {
        el.classList.add('hit');
        jview.hits.push(el);
      }
    }
    if (jview.hits.length) jsonFindGo(0);
    else updateFindCount();
  }

  function clearFind() {
    jview.hits.forEach(el => el.classList.remove('hit', 'hit-cur'));
    jview.hits = [];
    jview.idx = -1;
    jview.q = '';
    if (els.rFindInput) els.rFindInput.value = '';
    updateFindCount();
  }

  function openFind() {
    if (!els.rFindBar || !els.rJson || els.rJson.hidden) return;
    els.rFindBar.hidden = false;
    els.rFindInput.focus();
    els.rFindInput.select();
  }

  function closeFind() {
    if (!els.rFindBar) return;
    els.rFindBar.hidden = true;
    clearFind();
  }

  function highlightJson(src) {
    const re = /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;
    let out = '', last = 0, m;
    while ((m = re.exec(src)) !== null) {
      out += esc(src.slice(last, m.index));
      if (m[1] !== undefined) {
        out += m[2]
          ? '<span class="jt-key">' + esc(m[1]) + '</span><span class="jt-p">' + esc(m[2]) + '</span>'
          : '<span class="jt-str">' + esc(m[1]) + '</span>';
      } else if (m[3] !== undefined) {
        out += '<span class="jt-num">' + esc(m[3]) + '</span>';
      } else {
        out += '<span class="jt-lit">' + esc(m[4]) + '</span>';
      }
      last = m.index + m[0].length;
    }
    return out + esc(src.slice(last));
  }

  const STATUS_TEXT = {
    200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content',
    301: 'Moved', 302: 'Found', 304: 'Not Modified',
    400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found',
    405: 'Method Not Allowed', 409: 'Conflict', 422: 'Unprocessable', 429: 'Too Many Requests',
    500: 'Internal Error', 501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable'
  };

  /* ---------------------------------------------------------- 结果面板 */

  function statusClass(res) {
    if (res.loading) return 'st-wait';
    if (!res.ok) return 'st-err';
    if (res.status >= 200 && res.status < 300) return 'st-ok';
    if (res.status >= 300 && res.status < 400) return 'st-warn';
    return 'st-err';
  }

  /* 连接层失败（一个字节的响应都没拿到）时的提示。
     关键是要和 4xx/5xx 区分开：限流会返回状态码和正文，不会走到这里。 */
  /* 本地文件读失败：不要套用 netErrorText，那段通篇讲 DNS / TLS / 代理，
     对着"文件不存在"念一遍只会让人更糊涂。 */
  function fileErrorText(res) {
    const err = String(res.error || '读取失败').trim();
    return [
      '没能读到这个文件。', '',
      '  ' + err, '',
      '面板上方是 AHK 实际去找的位置（相对路径按程序目录算）。',
      '带 file:// 前缀也可以，file:///C:/x/y.json 和 file://c:\\x\\y.json 都认。'
    ].join('\n');
  }

  function netErrorText(res) {
    const err = String(res.error || '请求失败').trim();
    const lines = ['请求没有完成，没有拿到任何 HTTP 响应。', '', '  ' + err, ''];

    if (/超时/.test(err)) {
      lines.push('目标没有在限定时间内响应，可能是服务太慢，也可能链路根本不通。');
      lines.push('先把 timeout 调大再试；若仍超时，按下面的网络问题排查。');
      return lines.join('\n');
    }

    lines.push('这类错误发生在「还没拿到响应」的阶段（DNS / 连接 / TLS 握手），');
    lines.push('不是服务端限流——限流会返回 429、503 这样的状态码和响应正文。');
    lines.push('');
    lines.push('常见原因');
    lines.push('  1. 目标域名在当前网络被阻断：TCP 能连上，TLS 握手一发出去就被断开');
    lines.push('  2. 需要代理才能访问，而代理没启动、端口不通或规则没覆盖这个域名');
    lines.push('  3. 域名拼错、DNS 被污染，或目标服务临时故障');
    lines.push('');
    lines.push('可以试');
    lines.push('  · 用浏览器直接打开这个地址，确认本机网络到底能不能访问');
    lines.push('  · 换一个功能等价、网络可达的接口（例如 api.ipify.org → api64.ipify.org）');
    lines.push('  · 需要代理时先确认系统代理已开启，本工具走 WinHttp 的默认代理设置');
    return lines.join('\n');
  }

  /* 状态徽标只放短标签，长句交给正文和 title —— 一行 80 字的错误会把 URL 挤成 "htt..." */
  function shortErrLabel(err) {
    const s = String(err || '');
    const code = (s.match(/0x[0-9A-Fa-f]{8}/) || [''])[0];
    let label = '请求失败';
    if (/超时/.test(s)) label = '请求超时';
    else if (/解析|DNS/.test(s)) label = '域名解析失败';
    else if (/中断|重置/.test(s)) label = '连接被中断';
    else if (/无法连接|端口不可达/.test(s)) label = '连接失败';
    else if (/TLS|SSL|证书/.test(s)) label = 'TLS 握手失败';
    else if (/进程/.test(s)) label = '请求进程异常';
    return code ? label + ' ' + code : label;
  }

  function renderResult() {
    const res = state.result;
    const box = els.result;
    if (!box) return;
    if (!res) {
      box.hidden = true;
      return;
    }
    box.hidden = false;

    const item = res.item || {};
    const isDl = !!res.download;
    const isFile = !!res.file;
    if (isFile) {
      els.rMethod.textContent = 'FILE';
      els.rMethod.className = 'rmethod m-file';
    } else {
      els.rMethod.textContent = isDl ? 'GET' : (item.method || 'GET').toUpperCase();
      els.rMethod.className = 'rmethod m-' + (isDl ? 'get' : (item.method || 'GET').toLowerCase());
    }
    /* 显示最终请求地址（含 query 串），否则用户会以为 query 没生效；
       本地文件则显示 AHK 实际解析出来的绝对路径 —— 相对路径到底指到哪了，
       只有这一行能看出来 */
    const fullUrl = isFile
      ? (res.path || item.target || '')
      : (res.url || buildUrl(item) || '');
    els.rUrl.textContent = fullUrl;
    els.rUrl.title = fullUrl;

    /* 状态行 */
    if (res.loading) {
      els.rStatus.className = 'rstat st-wait';
      els.rStatus.textContent = isFile ? '读取中…' : (isDl ? '下载中…' : '请求中…');
    } else if (!res.ok) {
      els.rStatus.className = 'rstat st-err';
      els.rStatus.textContent = isFile ? '读取失败' : shortErrLabel(res.error);
      els.rStatus.title = res.error || '';
    } else if (isDl) {
      /* 下载没有"状态码文案"的需求，跳过/成功更直观 */
      const txt = res.skipped ? '已跳过（文件已存在）' : (res.status ? String(res.status) : '完成');
      els.rStatus.className = 'rstat ' + (res.skipped ? 'st-warn' : statusClass(res));
      els.rStatus.textContent = txt + (res.ms ? ' · ' + res.ms + 'ms' : '');
    } else if (isFile) {
      /* 本地文件没有状态码，报体积和耗时更实在 */
      els.rStatus.className = 'rstat st-ok';
      els.rStatus.textContent = '已读取'
        + (res.size ? ' · ' + fmtBytes(res.size) : '')
        + (res.ms ? ' · ' + res.ms + 'ms' : '');
    } else {
      const txt = (STATUS_TEXT[res.status] ? res.status + ' ' + STATUS_TEXT[res.status] : res.status ? String(res.status) : '无状态码');
      els.rStatus.className = 'rstat ' + statusClass(res);
      els.rStatus.textContent = txt + (res.ms ? ' · ' + res.ms + 'ms' : '');
    }

    /* 正文：优先显示 jsonPath 提取结果，可切到完整响应 */
    const an = analyzeResult(res);
    let text = res.body || '';
    let isJsonView = false;
    let treeVal;                      /* 有值 = 这份数据能画成可折叠的树 */
    let treeNote = '';

    if (isDl) {
      text = downloadSummary(res);
    } else if (res.view === 'body' && an.hasPath) {
      if (an.pathError) {
        text = '取路径失败：' + an.pathError;
      } else {
        text = prettyValue(an.extracted);
        isJsonView = typeof an.extracted !== 'string';
        if (isJsonView) treeVal = an.extracted;
      }
    } else if (an.isData && !an.empty) {
      /* 三种格式到这里已经都是普通对象/数组了，后面一视同仁 */
      text = JSON.stringify(an.data, null, 2);
      isJsonView = true;
      treeVal = an.data;
    }

    /* 行数太多就不建树：几万个 div 只会让面板卡住，不如老老实实显示文本 */
    let tree = null;
    if (isJsonView && treeVal !== undefined && !res.loading) {
      const got = jsonRows(treeVal);
      if (got.truncated) treeNote = '对象太大（超过 ' + JSON_TREE_MAX + ' 行），按纯文本显示';
      else tree = got.rows;
    }

    els.rPre.hidden = !!tree;
    els.rJson.hidden = !tree;
    els.rFind.hidden = !tree;
    if (!tree) els.rFindBar.hidden = true;
    /* 刷新只对"读本地文件"有意义；网络请求要重来就再选一次条目 */
    els.rRefresh.hidden = !isFile || res.loading;

    if (res.loading) {
      els.rPre.innerHTML = '<span class="jt-p">' + (isFile ? '正在读取…' : (isDl ? '正在下载…' : '等待响应…')) + '</span>';
      clearFind();
    } else if (!res.ok && !res.body && !isDl) {
      els.rPre.textContent = isFile ? fileErrorText(res) : netErrorText(res);
      clearFind();
    } else if (tree) {
      renderJsonTree(els.rJson, tree);
      clearFind();
    } else if (isJsonView) {
      els.rPre.innerHTML = highlightJson(text);
      clearFind();
    } else {
      /* 读的是本地文件时说"空文件"更准确 —— 这里根本没有响应 */
      els.rPre.textContent = text || (isFile ? '（空文件）' : '（空响应）');
      clearFind();
    }

    els.rPre.classList.toggle('rpre-json', isJsonView && !tree);

    /* 元信息 */
    const bits = [];
    if (isDl) {
      if (res.backup) bits.push('原文件已备份');
      if (res.skipped) bits.push('onExists: skip');
    } else {
      /* 先说清"按哪种语法看的"，后面那些提示才有上下文 */
      if (isFile && !res.loading && res.ok && FORMAT_LABEL[an.format])
        bits.push(FORMAT_LABEL[an.format]);
      if (an.multi) bits.push(an.docs + ' 个文档');
      /* 解析失败不占正文：原文照常显示，坏在哪儿写在这儿 */
      if (an.parseError) bits.push('解析失败：' + an.parseError);
      else if (!an.isData && !an.empty && !res.loading && res.body)
        bits.push('不是 ' + (FORMAT_LABEL[an.format] || 'JSON') + '，按原文显示');
      if (an.hasPath && res.view === 'body' && !an.pathError)
        bits.push('jsonPath: ' + (item.jsonPath || ''));
      if (an.hasPath && an.pathError) bits.push('取路径失败');
      if (res.truncated) bits.push('响应过大已截断');
      if (treeNote) bits.push(treeNote);
      if (tree && tree.length > JSON_AUTO_LINES) bits.push('点数 = 折叠，行尾 = 复制字段');
      /* 本地文件多给一句"这是磁盘上的，可能已经被改过"，省得以为是实时视图 */
      if (isFile && !res.loading && res.ok) bits.push('读的是磁盘内容，改完点「刷新」');
    }
    els.rMeta.textContent = bits.join(' · ');
    els.rMeta.hidden = !bits.length;

    /* 按钮 */
    els.rToggle.hidden = isDl || !an.hasPath;
    els.rToggle.textContent = res.view === 'body' ? '完整响应' : '只看结果';
    els.rExpand.hidden = !tree;
    els.rCollapse.hidden = !tree;

    state.viewText = text;
  }

  function closeResult() {
    state.result = null;
    if (els.result) els.result.hidden = true;
    closeFind();
    if (els.rJson) els.rJson.textContent = '';    /* 树不留在内存里，下次是新结果 */
  }

  /* 整个面板的"复制"和单个字段的复制共用这一条：
     剪贴板 API 在 WebView2 里偶尔会因为没有用户手势被拒，所以留着 execCommand 兜底 */
  function copyText(text, okMsg) {
    text = String(text == null ? '' : text);
    if (!text) { toast('没有可复制的内容'); return; }
    const done = () => toast(okMsg || ('已复制 ' + text.length + ' 字符'));
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, okMsg));
    } else {
      fallbackCopy(text, okMsg);
    }
  }

  function copyResult() {
    copyText(state.viewText || '', '');
  }

  function fallbackCopy(text, okMsg) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast(okMsg || '已复制');
    } catch (e) {
      toast('复制失败');
    }
    document.body.removeChild(ta);
  }

  /* ---------------------------------------------------------- 拉取在线配置 */

  const PULL_KEY = 'ql.pullUrl';

  function openPull() {
    if (!els.pullDlg) return;
    let last = '';
    try { last = localStorage.getItem(PULL_KEY) || ''; } catch (e) {}
    els.pullUrl.value = last;
    els.pullErr.hidden = true;
    els.pullOk.disabled = false;
    els.pullDlg.hidden = false;
    els.pullUrl.focus();
    els.pullUrl.select();
  }

  function closePull() {
    if (!els.pullDlg) return;
    els.pullDlg.hidden = true;
    if (els.q) els.q.focus();
  }

  function showPullErr(text) {
    els.pullErr.textContent = text;
    els.pullErr.hidden = false;
  }

  function submitPull() {
    const raw = String(els.pullUrl.value || '').trim();
    if (!raw) { showPullErr('请填写配置文件的网址'); return; }
    if (/\s/.test(raw)) { showPullErr('网址里不能有空格'); return; }
    /* 允许直接粘 example.com/x.json，协议头由这里（和 AHK 侧）补齐 */
    const url = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw;
    if (!/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(url)) {
      showPullErr('网址格式不对，例如 https://example.com/quicklaunch/config.json');
      return;
    }

    try { localStorage.setItem(PULL_KEY, url); } catch (e) {}
    els.pullOk.disabled = true;
    closePull();
    post({ type: 'pull-config', url: url });
    toast('正在拉取配置…', 2200);
  }

  /* ---------------------------------------------------------- 事件绑定 */

  function bind() {
    els.q = $('q');
    els.list = $('list');
    els.listSection = $('listSection');
    els.subjChip = $('subjChip');
    els.subjName = $('subjName');
    els.paramSection = $('paramSection');
    els.paramName = $('paramName');
    els.paramKind = $('paramKind');
    els.paramTable = $('paramTable');
    els.paramNote = $('paramNote');
    els.paramLine = $('paramLine');
    els.paramPreviewLabel = $('paramPreviewLabel');
    els.paramPreview = $('paramPreview');
    els.hintArgs = $('hintArgs');
    els.pinned = $('pinned');
    els.pinnedSection = $('pinnedSection');
    els.pinnedHint = $('pinnedHint');
    els.listTitle = $('listTitle');
    els.listCount = $('listCount');
    els.empty = $('empty');
    els.emptyText = $('emptyText');
    els.toast = $('toast');
    els.chips = $('chips');
    els.scopeTag = $('scopeTag');
    els.scopeText = $('scopeText');
    els.result = $('result');
    els.rMethod = $('rMethod');
    els.rUrl = $('rUrl');
    els.rStatus = $('rStatus');
    els.rPre = $('rPre');
    els.rMeta = $('rMeta');
    els.rToggle = $('rToggle');
    els.rRefresh = $('rRefresh');
    els.rExpand = $('rExpand');
    els.rCollapse = $('rCollapse');
    els.rJson = $('rJson');
    els.rFind = $('rFind');
    els.rFindBar = $('rFindBar');
    els.rFindInput = $('rFindInput');
    els.rFindCount = $('rFindCount');
    els.pullDlg = $('pullDlg');
    els.pullUrl = $('pullUrl');
    els.pullErr = $('pullErr');
    els.pullOk = $('pullOk');

    els.q.addEventListener('input', () => {
      state.noSplit = false;
      state.histIdx = null;
      state.sel = 0;
      state.selTouched = false;           /* 一打字就回到"文字说了算"，空格还是普通字符 */
      /* 参数态：输入框里只有参数，主体在 chip 上 */
      state.q = state.param ? (state.param.head + ' ' + els.q.value) : els.q.value;
      render();
    });

    els.q.addEventListener('keydown', e => {
      /* 输入法正在组字：空格/回车/方向键此刻都是在跟候选词打交道，一个都别抢 */
      if (e.isComposing) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!paramHistory(1)) moveSel(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!paramHistory(-1)) moveSel(-1);
      } else if (e.key === 'ArrowRight') {
        /* 只在补全真发生时抢键，否则保持"移动光标"的原生行为 */
        if (histComplete()) e.preventDefault();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        doLaunch();
      } else if (e.key === ' ' || e.code === 'Space') {
        /* 空格：高亮行是用户自己挪过去的，就为他进参数态（修"空格永远跳第一条"）。
           光标不在末尾、或选了一段文本时不动，让空格老老实实当字符用。 */
        const target = spaceTarget(state.results[state.sel], state.param, state.selTouched);
        if (target && caretAtEnd()) {
          e.preventDefault();
          enterParamFor(target);
        }
      } else if (e.key === 'Tab') {
        e.preventDefault();
        if (!state.param) { toggleCmd(); return; }
        /* 参数态：路径 → 补目录；不补就退回原来的「补一个分隔空格」 */
        if (!completePath()) setTail(els.q.value + ' ');
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onEscape();
      } else if (e.key === 'Backspace' && state.param && els.q.value === '') {
        e.preventDefault();
        exitParam();
      } else if (e.key === 'k' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault(); els.q.select();
      }
    });

    document.addEventListener('keydown', e => {
      /* Ctrl+F：面板开着就搜面板里的响应，不交给 WebView2 自带的查找 */
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'f' || e.key === 'F')) {
        if (state.result && els.result && !els.result.hidden) {
          e.preventDefault();
          openFind();
          return;
        }
      }
      if (e.key !== 'Escape') return;
      /* 弹层开着时 Esc 只关弹层，别顺手把窗口也藏了 */
      if (els.pullDlg && !els.pullDlg.hidden) { closePull(); return; }
      if (document.activeElement !== els.q) onEscape();
    });

    /* 作用域胶囊：点一下清掉前缀，退回上层的搜索词 */
    $('scopeClear').addEventListener('click', () => setQuery(state.term || ''));
    $('subjClear').addEventListener('click', () => exitParam());
    $('rClose').addEventListener('click', closeResult);
    $('rCopy').addEventListener('click', copyResult);
    els.rRefresh.addEventListener('click', refreshResult);
    els.rExpand.addEventListener('click', () => jsonSetAll(true));
    els.rCollapse.addEventListener('click', () => jsonSetAll(false));
    els.rToggle.addEventListener('click', () => {
      if (!state.result) return;
      state.result.view = state.result.view === 'body' ? 'full' : 'body';
      renderResult();
    });

    /* 面板内搜索：Ctrl+F 打开，Enter/↓ 下一个，Shift+Enter/↑ 上一个 */
    els.rFind.addEventListener('click', openFind);
    $('rFindClose').addEventListener('click', closeFind);
    $('rFindPrev').addEventListener('click', () => jsonFindGo(jview.idx - 1));
    $('rFindNext').addEventListener('click', () => jsonFindGo(jview.idx + 1));
    els.rFindInput.addEventListener('input', () => jsonFind(els.rFindInput.value));
    els.rFindInput.addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        jsonFindGo(jview.idx + (e.shiftKey ? -1 : 1));
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        jsonFindGo(jview.idx + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        jsonFindGo(jview.idx - 1);
      } else if (e.key === 'Escape') {
        /* 只关搜索栏，别把整个结果面板一起关掉（document 上那个 Esc 会这么做） */
        e.preventDefault();
        e.stopPropagation();
        closeFind();
        if (els.q) els.q.focus();
      }
    });

    // 标题栏拖拽
    const bar = $('titlebar');
    if (NATIVE_DRAG) {
      /* 交给 WebView2 / Windows：这块区域被上报成 HTCAPTION，系统自己跑移动循环。
         不用再往 AHK 发 drag-start，因此也不会有轮询 g.Move 造成的闪烁和漂移。 */
      bar.classList.add('nc-drag');
    } else {
      /* 兜底：不支持原生拖拽时，页面只发「开始/结束」，由 AHK 跟随鼠标移动窗口 */
      let dragging = false;
      const endDrag = () => {
        if (!dragging) return;
        dragging = false;
        post({ type: 'drag-end' });
      };
      bar.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest('.wbtn')) return;
        dragging = true;
        post({ type: 'drag-start' });
        try { bar.setPointerCapture(e.pointerId); } catch (_) {}
        e.preventDefault();
      });
      bar.addEventListener('pointerup', endDrag);
      bar.addEventListener('pointercancel', endDrag);
      window.addEventListener('blur', endDrag);
    }

    $('btnHide').addEventListener('click', () => post({ type: 'hide' }));
    /* ✕ 只隐藏到托盘，不退出进程 —— 否则全局热键就再也唤不出窗口了 */
    $('btnExit').addEventListener('click', () => post({ type: 'close' }));
    $('btnReload').addEventListener('click', () => post({ type: 'reload' }));
    $('btnOpenCfg').addEventListener('click', () => post({ type: 'open-config' }));
    $('btnPullCfg').addEventListener('click', openPull);
    $('pullCancel').addEventListener('click', closePull);
    $('pullOk').addEventListener('click', submitPull);
    els.pullUrl.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); submitPull(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePull(); }
    });
    /* 点遮罩 = 关掉；点弹层内部不关 */
    els.pullDlg.addEventListener('mousedown', e => {
      if (e.target === els.pullDlg) closePull();
    });

    document.addEventListener('contextmenu', e => e.preventDefault());
  }

  /* Tab：在「全量」和「命令模式」之间切，关键词保留。
     注意 @net 后面直接接关键词必须留空格，否则 @netip 会被当成一个分组 id */
  function toggleCmd() {
    const isCmd = state.scope === 'cmd' || state.scope === 'group-cmd';
    const gid = state.groupId;
    const term = state.term || '';
    /* 切范围不该把人选好的行切没了：记下 id，换完再找回来（找不回才回第一行） */
    const keep = state.results[state.sel];
    const keepId = keep ? keep.id : '';

    let q = gid ? '@' + gid : '';
    if (isCmd) {
      if (gid && term) q += ' ';
      q += term;
    } else {
      q += '>' + term;
    }
    setQuery(q);

    const idx = selIndexById(state.results, keepId);
    if (idx > 0) {
      state.sel = idx;
      /* 找回来了，就等于"用户仍然选着这一行"：接着按空格可以直接填参数 */
      state.selTouched = true;
      highlight();
      updateHint();
    }
  }

  /* Esc 分层退：结果面板 -> 查询串 -> 隐藏窗口 */
  function onEscape() {
    if (state.result) { closeResult(); return; }
    if (state.param) { exitParam(); return; }
    if (state.q) { setQuery(''); return; }
    post({ type: 'hide' });
  }

  /* ---------------------------------------------------------- 命令行接口

     AHK 把一个请求原样转成 window.__cli({rid, mode, q, args, first})：
       search —— 打开窗口并把查询填好（和手敲完全等价）
       list   —— 只返回候选，不动界面
       run    —— 直接执行，参数按参数态那套原文分配

     每条请求都必须以 cliDone 收尾（AHK 在等这条回执，--wait 的调用方也在等）。
     慢请求（webhook / download / jsonfile）由结果回调收尾，期间 cliBusy 一直为真，
     后面的请求排在队里 —— 命令行本来就该一条一条来。
     ---------------------------------------------------------- */

  const cliQ = [];
  let cliBusy = false;
  let cliCur = null;

  /* 一次 CLI 不可能同时跑两条，所以"当前请求"用一个槽就够 */
  function cliDone(code, text, payload) {
    const req = cliCur;
    if (!req || !cliBusy) return;
    cliBusy = false;
    cliCur = null;
    const body = Object.assign(
      { ok: code === 0, code: code, text: text || '' },
      payload || {}
    );
    post({
      type: 'cli-result',
      rid: req.rid,
      code: code,
      text: body.text,
      json: JSON.stringify(body)
    });
    setTimeout(cliPump, 0);
  }

  function cliPump() {
    if (cliBusy || !cliQ.length) return;
    const req = cliQ.shift();
    cliBusy = true;
    cliCur = req;
    try {
      cliExec(req);
    } catch (e) {
      cliDone(4, '内部错误：' + ((e && e.message) || e));
    }
  }

  function cliExec(req) {
    const mode = String(req.mode || 'search');

    if (mode === 'search') {
      setQuery(String(req.q || ''));
      post({ type: 'cli-applied', rid: req.rid });
      cliDone(0, req.q ? ('已打开查询：' + req.q) : '已打开启动器', { q: String(req.q || '') });
      return;
    }

    if (mode === 'list') {
      const hit = cliRank(String(req.q || '')).slice(0, 80);
      if (!hit.length) { cliDone(1, '没有匹配的条目：' + (req.q || '')); return; }
      const items = hit.map(x => ({
        id: x.it.id, name: x.it.name, type: x.it.type,
        subtitle: x.it.subtitle, score: Math.round(x.s),
        /* hidden 只是"界面里别出现"，命令行照样列出来 —— 顺带告诉调用方它藏了，
           免得脚本里翻不到这条为什么在界面上没见过 */
        hidden: !!x.it.hidden
      }));
      const lines = items.map(x => x.id + '\t' + x.name + '\t' + x.type);
      cliDone(0, lines.join('\n'), { items: items });
      return;
    }

    /* run */
    const r = cliResolve(String(req.q || ''), !!req.first);
    if (r.none) {
      cliDone(1, '没找到匹配的条目：' + (req.q || ''));
      return;
    }
    if (r.amb) {
      const list = r.amb.slice(0, 12);
      const items = list.map(it => ({ id: it.id, name: it.name, type: it.type, hidden: !!it.hidden }));
      const lines = items.map(x => x.id + '\t' + x.name + '\t' + x.type);
      cliDone(2, '有多个条目匹配，请写全 id 或名称，或加 --first 取第一条：\n'
        + lines.join('\n'), { items: items });
      return;
    }

    const item = r.item;
    req._item = item;
    /* 先让 AHK 决定要不要把窗口显示出来，再执行 */
    post({ type: 'cli-applied', rid: req.rid });

    const ok = launch(item, String(req.args || ''), { cli: true, quiet: !!req.quiet });
    if (!ok) return;                 /* launch 内部已经 cliDone */
    if (item.type === 'webhook' || item.type === 'download' || item.type === 'jsonfile')
      return;                        /* 结果回调收尾 */
    /* app / cmd / ahk / folder / url：等 AHK 的 run-ack 收尾 */
  }

  /* 打分排序：和界面上 renderNormal 完全同一套（同一个 scoreOf + 频率加成） */
  function cliRank(q) {
    const parsed = parseQuery(q || '');
    let scope = parsed.scope;
    const group = findGroup(parsed.groupId);
    if ((scope === 'group' || scope === 'group-cmd') && !group)
      scope = parsed.term ? 'all' : 'group';
    const base = sourceFor(scope, group);
    const term = String(parsed.term || '').toLowerCase();
    if (!term) return base.map(it => ({ it: it, s: 0 }));
    return base
      .map(it => {
        const s = scoreOf(it, term);
        return { it: it, s: s ? s * (1 + usageBoost(it.id) / 100) : 0 };
      })
      .filter(x => x.s > 0)
      .sort((a, b) => b.s - a.s);
  }

  /* 解析顺序：id 全等 → name 全等 → 搜索。有多个候选一律算歧义，
     不替用户猜 —— 脚本里静默跑错条目比报错难查得多。 */
  function cliResolve(q, first) {
    const s = String(q || '').trim();
    if (!s) return { none: true };
    const low = s.toLowerCase();

    const byId = state.all.filter(it => String(it.id || '').toLowerCase() === low);
    if (byId.length === 1) return { item: byId[0] };
    const byName = state.all.filter(it => String(it.name || '').toLowerCase() === low);
    if (byName.length === 1) return { item: byName[0] };
    if (byId.length > 1) return { amb: byId };
    if (byName.length > 1) return { amb: byName };

    const ranked = cliRank(s).map(x => x.it);
    if (!ranked.length) return { none: true };
    if (ranked.length === 1) return { item: ranked[0] };
    if (first) return { item: ranked[0] };
    return { amb: ranked };
  }

  window.__cli = function (req) {
    if (!req || !req.rid) return false;
    cliQ.push(req);
    cliPump();
    return true;
  };

  /* ---------------------------------------------------------- AHK -> JS */

  function bindBridge() {
    if (!HAS_BRIDGE) {
      $('badge').textContent = '预览模式';
      return;
    }
    /* 页面里的异常默认只打在 DevTools 里，用户看不到；
       转发到 AHK 写进 launcher.log，白屏/点不动这类问题才有据可查 */
    window.addEventListener('error', e => {
      post({ type: 'log', text: 'JS error: ' + e.message + ' @' + (e.filename || '') + ':' + e.lineno });
    });
    window.addEventListener('unhandledrejection', e => {
      const r = e.reason;
      post({ type: 'log', text: 'JS reject: ' + ((r && (r.stack || r.message)) || r) });
    });

    window.chrome.webview.addEventListener('message', ev => {
      const msg = typeof ev.data === 'string' ? safeParse(ev.data) : ev.data;
      if (!msg || !msg.type) return;
      switch (msg.type) {
        case 'icons': {
          const map = msg.map || {};
          Object.keys(map).forEach(k => { state.iconMap[k.toLowerCase()] = map[k]; });
          render();
          break;
        }
        case 'toast':
          toast(msg.text || '');
          break;
        case 'http-result':
          onHttpResult(msg);
          break;
        case 'download-result':
          onDownloadResult(msg);
          break;
        case 'jsonfile-result':
          onJsonFileResult(msg);
          break;
        case 'fs-result':
          onFsResult(msg);
          break;
        case 'dropped':
          /* 拖进来的文件：AHK 拦下 file:/// 导航后把原始 URI 送过来 */
          onDropped(msg.uri || '');
          break;
        case 'run-ack':
          /* AHK 那边真正起了进程（或报了错），命令行执行的收尾回执 */
          if (cliBusy && cliCur && cliCur.rid === msg.rid) {
            const nm = cliCur._item ? cliCur._item.name : '';
            cliDone(msg.ok ? 0 : 4, msg.ok ? ('已启动：' + nm) : ('启动失败：' + (msg.msg || '')));
          }
          break;
      }
    });
  }

  function safeParse(s) {
    try { return JSON.parse(s); } catch (e) { return null; }
  }

  /* 由 AHK 调用 */
  window.__onShow = function () {
    els.q.focus();
    els.q.select();
  };

  window.__applyConfig = function (cfg) {
    applyConfig(cfg);
    /* hidden 条目也算"配置里有"，所以总数照旧报 state.all；再单独点一下有几条藏了，
       否则用户加完 hidden 发现界面少了几条会以为配置丢了 */
    const marks = [];
    if (state.hidCount) marks.push(state.hidCount + ' 项 hidden');
    if (state.offCount) marks.push(state.offCount + ' 项已停用');
    let msg = '配置已更新，共 ' + state.all.length + ' 项'
      + (marks.length ? '（' + marks.join('、') + '）' : '');
    if (state.tplBad.length) msg += '；有 ' + state.tplBad.length + ' 个条目的模板变量写错了';
    else if (state.tplWarn.length) msg += '；有 ' + state.tplWarn.length + ' 个条目用了 {{…}} 但没声明 params';
    toast(msg, state.tplBad.length || state.tplWarn.length ? 6000 : 2000);
  };

  /* 测试用：暴露纯函数，方便 node 侧抽出来跑用例 */
  window.__qlTest = {
    parseQuery, getByPath, highlightJson, buildUrl, toQueryString,
    jsonRows, keySeg, jsonValText,
    renderJsonTree, jsonFind, clearFind, jsonSetAll,
    plainData, parseStructured, describeParseError, analyzeResult,
    scoreOf: scoreOf, scoreOne: scoreOne, fieldQuality: fieldQuality,
    subseqQuality: subseqQuality, lastTokenRange: lastTokenRange,
    splitForComplete: splitForComplete, histComplete: histComplete,
    cliRank: cliRank, cliResolve: cliResolve,
    parseAt: parseAt, parseEvery: parseEvery, parseDays: parseDays,
    normalizeSchedules: normalizeSchedules,
    visibleOf: visibleOf, sourceFor: sourceFor,
    fillTemplate: fillTemplate, tplVars: tplVars, templateIssues: templateIssues,
    builtinValue: builtinValue, builtinIssues: builtinIssues, hasBuiltin: hasBuiltin,
    applyParams: applyParams, joinTokens: joinTokens
  };

  /* ---------------------------------------------------------- 启动 */

  function init() {
    bind();
    bindBridge();

    /* 使用记录先就位：render 里的排序和角标都要读它 */
    state.usage = loadUsage();

    const cfg = boot && boot.config;
    if (cfg) {
      applyConfig(cfg);
    } else {
      applyConfig(null);
      toast('预览模式：直接用浏览器打开了界面', 2600);
    }

    els.q.focus();
    post({ type: 'ready' });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
