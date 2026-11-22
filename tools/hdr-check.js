/* ============================================================
   请求头动态值实测：{{#ts}} {{#uuid}} {{#nonce:N}} {{#env:NAME}} {{#date:格式}}
                      {{#md5|sha1|sha256|sha384|sha512}} {{#base64[url]}} {{#hmac[-算法]}}

   这些函数只存在于 AHK 侧，前端跑不到，所以不能像 app.js 那样直接 require。
   做法与 out-check.js 一致：从 launcher.ahk 里把函数体抽出来拼成一个探针跑，
   再把结果交回 node，用 crypto 独立算一遍 HMAC/SHA-256 做对照。

   用法：node tools/hdr-check.js
   ============================================================ */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const AHK = path.join(ROOT, 'runtime', 'AutoHotkey64.exe');
const GEN = path.join(os.tmpdir(), 'ql_hdr_probe.ahk');
const LOG = path.join(os.tmpdir(), 'ql_hdr_probe.log');

function extractFn(src, name) {
  const tag = '\n' + name + '(';
  const s = src.indexOf(tag);
  if (s < 0) throw new Error('launcher.ahk 里找不到函数 ' + name);
  /* 函数体里的 } 都有缩进，行首顶格的 } 只有函数结束那一个 */
  const e = src.indexOf('\n}\n', s);
  if (e < 0) throw new Error(name + ' 没有闭合');
  return src.slice(s + 1, e + 2);
}

function build() {
  /* 统一成 LF 再抽取：仓库里 core.autocrlf=true，检出到工作区就是 CRLF，
     而下面找"行首顶格的 }"用的是 '\n}\n' —— 遇上 \r\n 会一个都找不到，
     报「HdrExpand 没有闭合」，看着像源码坏了，其实只是行尾。 */
  const src = fs.readFileSync(path.join(ROOT, 'launcher.ahk'), 'utf8').replace(/\r\n/g, '\n');

  const keys = /global SIG_KEYS := Map\([\s\S]*?\n\)/.exec(src);
  if (!keys) throw new Error('找不到 SIG_KEYS 定义');

  const fns = ['HdrExpand', 'HdrEval', 'HdrInline', 'HdrEnv', 'HdrDate', 'DtFormat', 'DtPart', 'HashAlgo', 'HdrLine'
    , 'UuidV4', 'RandAlnum', 'HashHex', 'B64Encode'
    , 'HdrFile', 'HdrFileHash', 'ReadBlob', 'IsBinaryBlob', 'B64OfBlob', 'HashHexBytes'
    , 'FileTargetPath', 'ReadTextFile', 'UriDecode', 'ExpandEnvVars', 'FmtBytes', 'CleanComError']
    .map(n => extractFn(src, n)).join('\n\n');

  const driver = `
#Requires AutoHotkey v2.0
#Warn All, Off

${keys[0]}

global SCRIPT_DIR := "C:\\Tools\\launcher"
global TPL_FILE_MAX := 2 * 1024 * 1024

${fns}

Log(s) {
    FileAppend(s . "\`n", "${LOG.replace(/\\/g, '\\\\')}", 'UTF-8-RAW')
}

TryEval(expr) {
    try
        return expr()
    catch as e
        return 'ERR:' e.Message
}

try FileDelete("${LOG.replace(/\\/g, '\\\\')}")

D := A_ScriptDir
try FileDelete(D '\\t_txt.txt')
FileAppend('hello 中文', D '\\t_txt.txt', 'UTF-8')
try FileDelete(D '\\t_nl.txt')
FileAppend('token-abc' Chr(10), D '\\t_nl.txt', 'UTF-8')
try FileDelete(D '\\t_tpl.txt')
FileAppend('{{#ts}} keep', D '\\t_tpl.txt', 'UTF-8')
try FileDelete(D '\\t_u16.txt')
FileAppend('utf16 中文', D '\\t_u16.txt', 'UTF-16')
try FileDelete(D '\\t_empty.txt')
FileOpen(D '\\t_empty.txt', 'w').Close()
try FileDelete(D '\\t_bin.png')
bb := Buffer(8, 0)
NumPut('UChar', 0x89, bb, 0)
NumPut('UChar', 0x50, bb, 1)
NumPut('UChar', 0x00, bb, 2)
NumPut('UChar', 0xFF, bb, 3)
bf := FileOpen(D '\\t_bin.png', 'w')
bf.RawWrite(bb, 8)
bf.Close()

Log('ts=' HdrExpand('{{#ts}}'))
Log('tsms=' HdrExpand('{{#tsms}}'))
Log('uuid=' HdrExpand('{{#uuid}}'))
Log('nonce16=' HdrExpand('{{#nonce}}'))
Log('nonce8=' HdrExpand('{{#nonce:8}}'))
Log('nonce_big=' HdrExpand('{{#nonce:999}}'))
Log('date_def=' HdrExpand('{{#date}}'))
Log('date_iso=' HdrExpand('{{#date:yyyy-MM-dd HH:mm:ss}}'))
Log('date_compact=' HdrExpand('{{#date:yyyyMMddHHmmss}}'))
Log('date_ymd=' HdrExpand('{{#date:yyyy-MM-dd}}'))
Log('date_cn=' HdrExpand('{{#date:yyyy年MM月dd日}}'))
Log('date_quote=' HdrExpand("{{#date:yyyy'T'MM}}"))
Log('date_openq=' HdrExpand("{{#date:yyyy'}}"))
Log('date_12=' HdrExpand('{{#date:h tt}}'))
Log('date_12p=' HdrExpand('{{#date:hh}}'))
Log('date_ms=' HdrExpand('{{#date:SSS}}'))
Log('date_X=' HdrExpand('{{#date:X}}'))
Log('date_x=' HdrExpand('{{#date:x}}'))
Log('date_M=' HdrExpand('{{#date:M}}'))
Log('date_d=' HdrExpand('{{#date:d}}'))
Log('date_H=' HdrExpand('{{#date:H}}'))
Log('date_m=' HdrExpand('{{#date:m}}'))
Log('date_s=' HdrExpand('{{#date:s}}'))
Log('date_day=' HdrExpand('{{#date:ddd}}'))
Log('date_month=' HdrExpand('{{#date:MMM}}'))
Log('date_nested=' HdrExpand('{{#hmac:demo:{date:yyyy-MM-dd}}}'))
Log('date_nested2=' HdrExpand('{{#hmac:demo:{date}}}'))
Log('time_def=' HdrExpand('{{#time}}'))
Log('time_fmt=' HdrExpand('{{#time:HHmmss}}'))
Log('utc_def=' HdrExpand('{{#utc}}'))
Log('utc_ymd=' HdrExpand('{{#utc:yyyy-MM-dd}}'))
Log('date_body=' HdrExpand('{"d": "{{#date:yyyy-MM-dd}}", "n": 1}'))
Log('sha256_abc=' HdrExpand('{{#sha256:abc}}'))
Log('sha256_empty=' HdrExpand('{{#sha256:}}'))
Log('hmac_abc=' HdrExpand('{{#hmac:demo:abc}}'))
Log('hmac_empty=' HdrExpand('{{#hmac:demo:}}'))
Log('nested=' HdrExpand('{{#hmac:demo:{ts}}}'))
Log('nested_ts=' HdrExpand('{{#ts}}'))
Log('unknown=' HdrExpand('{{#foo:bar}}'))
Log('unknown2=' HdrExpand('{{#noColon}}'))
Log('literal=' HdrExpand('X-Test: hello world'))
Log('mixed=Bearer x' HdrExpand('{{#ts}}'))
Log('badkey=' TryEval(() => HdrExpand('{{#hmac:nope:abc}}')))
Log('badhmac=' TryEval(() => HdrExpand('{{#hmac:noColonAtAll}}')))
Log('whole=' HdrExpand('Authorization: Bearer {{#hmac:demo:{ts}}}'))
Log('case=' HdrExpand('{{#TS}}'))
Log('nospaced=' HdrExpand('{{#ts}}{{#ts}}'))

EnvSet('QL_HDR_ENV', 'hello-env')
EnvSet('QL_HDR_NL', 'a' Chr(13) Chr(10) 'b')
Log('env=' HdrExpand('{{#env:QL_HDR_ENV}}'))
Log('env_missing=' TryEval(() => HdrExpand('{{#env:QL_HDR_NOPE}}')))
Log('env_noname=' TryEval(() => HdrExpand('{{#env:}}')))
Log('line_ok=' HdrLine('X-Ok: {{#env:QL_HDR_ENV}}'))
Log('line_crlf=' TryEval(() => HdrLine('X-Bad: {{#env:QL_HDR_NL}}')))
Log('md5=' HdrExpand('{{#md5:abc}}'))
Log('sha1=' HdrExpand('{{#sha1:abc}}'))
Log('sha384=' HdrExpand('{{#sha384:abc}}'))
Log('sha512=' HdrExpand('{{#sha512:abc}}'))
Log('hmac_md5=' HdrExpand('{{#hmac-md5:demo:abc}}'))
Log('hmac_sha1=' HdrExpand('{{#hmac-sha1:demo:abc}}'))
Log('hmac_sha512=' HdrExpand('{{#hmac-sha512:demo:abc}}'))
Log('b64=' HdrExpand('{{#base64:abc}}'))
Log('b64_cn=' HdrExpand('{{#base64:中文}}'))
Log('b64_empty=' HdrExpand('{{#base64:}}'))
Log('b64url=' HdrExpand('{{#base64url:??>}}'))
Log('b64url_pad=' HdrExpand('{{#base64url:ab}}'))
Log('b64_ts=' HdrExpand('{{#base64:{ts}}}'))
Log('b64_ts_v=' HdrExpand('{{#ts}}'))
Log('sha3=' HdrExpand('{{#sha3:abc}}'))
Log('f_text=' HdrExpand('{{#file:' D '\\t_txt.txt}}'))
Log('f_trimnl=' HdrExpand('{{#file:' D '\\t_nl.txt}}'))
Log('f_raw=' StrReplace(HdrExpand('{{#file-raw:' D '\\t_nl.txt}}'), Chr(10), '<LF>'))
Log('f_u16=' TryEval(() => HdrExpand('{{#file:' D '\\t_u16.txt}}')))
Log('f_empty=' HdrExpand('{{#file:' D '\\t_empty.txt}}'))
Log('f_bin=' TryEval(() => HdrExpand('{{#file:' D '\\t_bin.png}}')))
Log('f_missing=' TryEval(() => HdrExpand('{{#file:' D '\\nope.txt}}')))
Log('f_dir=' TryEval(() => HdrExpand('{{#file:' D '}}')))
Log('f_emptyarg=' TryEval(() => HdrExpand('{{#file:}}')))
Log('f_b64=' HdrExpand('{{#filebase64:' D '\\t_txt.txt}}'))
Log('f_b64bin=' HdrExpand('{{#filebase64:' D '\\t_bin.png}}'))
Log('f_hash=' HdrExpand('{{#filehash:sha256:' D '\\t_txt.txt}}'))
Log('f_hashmd5=' HdrExpand('{{#filehash:md5:' D '\\t_txt.txt}}'))
Log('f_hashcase=' HdrExpand('{{#filehash:SHA1:' D '\\t_txt.txt}}'))
Log('f_hashbad=' TryEval(() => HdrExpand('{{#filehash:sha3:' D '\\t_txt.txt}}')))
Log('f_hashnop=' TryEval(() => HdrExpand('{{#filehash:sha256}}')))
Log('f_guard=' HdrExpand('{{#file:' D '\\t_tpl.txt}}'))
Log('f_in_body=' HdrExpand('{"p": {{#file:' D '\\t_txt.txt}}, "n": 1}'))
Log('f_in_hdr=' HdrLine('X-Token: {{#file:' D '\\t_nl.txt}}'))
ExitApp(0)
`;

  fs.writeFileSync(GEN, driver, 'utf8');
}

let fails = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log('  ok   ' + name);
  } else {
    console.log('  FAIL ' + name + (detail ? '  -> ' + detail : ''));
    fails++;
  }
}

function main() {
  build();
  try { fs.unlinkSync(LOG); } catch (e) {}

  const r = spawnSync(AHK, ['/ErrorStdOut', '/force', GEN], { timeout: 60000, encoding: 'utf8' });
  if ((r.stderr || '').trim()) console.log('[AHK stderr] ' + r.stderr.trim());
  if (!fs.existsSync(LOG)) {
    console.log('探针没有产出日志，AHK 可能没跑起来（status=' + r.status + '）');
    process.exit(1);
  }

  const kv = {};
  fs.readFileSync(LOG, 'utf8').split(/\r?\n/).forEach(line => {
    const i = line.indexOf('=');
    if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1);
  });

  const now = Math.floor(Date.now() / 1000);
  const SECRET = 'ql-demo-2026-secret';

  console.log('\n== 时间戳 / 随机 ==');
  check('{{#ts}} 是 10 位数字', /^\d{10}$/.test(kv.ts || ''), kv.ts);
  check('{{#ts}} 与系统时间相差 < 120s', Math.abs(Number(kv.ts) - now) < 120, kv.ts + ' vs ' + now);
  check('{{#tsms}} 是 13 位数字', /^\d{13}$/.test(kv.tsms || ''), kv.tsms);
  check('{{#tsms}} 与系统时间相差 < 120s', Math.abs(Number(kv.tsms) / 1000 - now) < 120);
  check('{{#uuid}} 是 v4 形态', /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(kv.uuid || ''), kv.uuid);
  check('{{#nonce}} 默认 16 位', /^[a-z0-9]{16}$/.test(kv.nonce16 || ''), kv.nonce16);
  check('{{#nonce:8}} 是 8 位', /^[a-z0-9]{8}$/.test(kv.nonce8 || ''), kv.nonce8);
  check('{{#nonce:999}} 回落到 16 位', /^[a-z0-9]{16}$/.test(kv.nonce_big || ''), kv.nonce_big);

  console.log('\n== 日期时间（{{#date}} / {{#time}} / {{#utc}}）==');
  const pad = n => String(n).padStart(2, '0');
  const nowMs = Date.now();
  const hms = s => {
    const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(s || '');
    return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : NaN;
  };
  /* AHK 与 node 是两次独立的「现在」，所以时间点用 ±120s 容差、形状用正则；
     只有「同一次 AHK 输出之间」的互相比对才敢要求严格相等 */
  check('{{#date}} 缺省 yyyy-MM-dd', /^\d{4}-\d{2}-\d{2}$/.test(kv.date_def || ''), kv.date_def);
  const isoMs = Date.parse((kv.date_iso || '').replace(' ', 'T'));
  check('{{#date:yyyy-MM-dd HH:mm:ss}} 是本地时间（±120s）',
    Number.isFinite(isoMs) && Math.abs(isoMs - nowMs) < 120000,
    kv.date_iso + ' vs ' + new Date(nowMs).toLocaleString());
  check('{{#date:yyyyMMddHHmmss}} 是 14 位数字', /^\d{14}$/.test(kv.date_compact || ''), kv.date_compact);
  check('紧凑写法与 ISO 同一天', (kv.date_compact || '').slice(0, 8) === (kv.date_ymd || '').replace(/-/g, ''),
    kv.date_compact + ' vs ' + kv.date_ymd);
  check('中文字面量原样保留', /^\d{4}年\d{2}月\d{2}日$/.test(kv.date_cn || ''), kv.date_cn);
  check("单引号里的 T 不当 token", /^\d{4}T\d{2}$/.test(kv.date_quote || ''), kv.date_quote);
  check('落单的单引号不吞掉后面', /^\d{4}'$/.test(kv.date_openq || ''), kv.date_openq);
  check('{{#date:SSS}} 三位毫秒', /^\d{3}$/.test(kv.date_ms || ''), kv.date_ms);
  check('{{#date:X}} 约等于当前 Unix 秒', Math.abs(Number(kv.date_X) - nowMs / 1000) < 120, kv.date_X);
  check('{{#date:x}} 约等于当前 Unix 毫秒', Math.abs(Number(kv.date_x) - nowMs) < 120000, kv.date_x);
  check('{{#date:M}} 与 ISO 月份一致、无补零',
    kv.date_M === String(Number((kv.date_ymd || '').slice(5, 7))), kv.date_M + ' vs ' + kv.date_ymd);
  check('{{#date:d}} 与 ISO 日期一致、无补零',
    kv.date_d === String(Number((kv.date_ymd || '').slice(8, 10))), kv.date_d + ' vs ' + kv.date_ymd);
  check('{{#date:H}} 与 ISO 小时一致、无补零',
    kv.date_H === String(Number((kv.date_iso || '').slice(11, 13))), kv.date_H + ' vs ' + kv.date_iso);
  check('{{#date:m}} / {{#date:s}} 与 ISO 一致',
    kv.date_m === String(Number((kv.date_iso || '').slice(14, 16))) &&
    kv.date_s === String(Number((kv.date_iso || '').slice(17, 19))),
    kv.date_m + ':' + kv.date_s + ' vs ' + kv.date_iso);
  check('12 小时制 + AM/PM 拼得出来', /^\d{1,2} \S+$/.test(kv.date_12 || ''), kv.date_12);
  check('hh 两位数、且与 h 是同一个钟点',
    /^\d{2}$/.test(kv.date_12p || '') && Number(kv.date_12p) >= 1 && Number(kv.date_12p) <= 12 &&
    Number(kv.date_12p) === Number((kv.date_12 || ' ').split(' ')[0]),
    kv.date_12p + ' vs ' + kv.date_12);
  check('ddd 是星期名（本地化）', /^\S{1,12}$/.test(kv.date_day || ''), kv.date_day);
  check('MMM 是月份名（本地化）', /^\S{1,12}$/.test(kv.date_month || ''), kv.date_month);
  /* 跨零点的那一秒里 date_ymd 与 date_def 可能差一天，两个都试一下 */
  const nestedDateOk = [kv.date_ymd, kv.date_def].some(d =>
    kv.date_nested === crypto.createHmac('sha256', SECRET).update(d).digest('hex'));
  check('{{#hmac:demo:{date:yyyy-MM-dd}}} 里层先展开', nestedDateOk, kv.date_nested);
  const nestedDateDefaultOk = [kv.date_ymd, kv.date_def].some(d =>
    kv.date_nested2 === crypto.createHmac('sha256', SECRET).update(d).digest('hex'));
  check('{{#hmac:demo:{date}}} 缺省格式也能嵌套', nestedDateDefaultOk, kv.date_nested2);
  check('{{#time}} 缺省 HH:mm:ss', /^\d{2}:\d{2}:\d{2}$/.test(kv.time_def || ''), kv.time_def);
  check('{{#time}} 与 ISO 那行是同一个钟点（±2s）',
    Math.abs(hms(kv.time_def) - hms((kv.date_iso || '').slice(11))) <= 2 ||
    Math.abs(hms(kv.time_def) - hms((kv.date_iso || '').slice(11))) >= 86398,
    kv.time_def + ' vs ' + kv.date_iso);
  check('{{#time:HHmmss}} 去掉了分隔符',
    (kv.time_fmt || '') === (kv.time_def || '').replace(/:/g, ''), kv.time_fmt + ' vs ' + kv.time_def);
  check('{{#utc}} 是 ISO 8601 带 Z', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(kv.utc_def || ''), kv.utc_def);
  check('{{#utc}} 与当前时刻相差 < 120s', Math.abs(Date.parse(kv.utc_def) - nowMs) < 120000, kv.utc_def);
  check('{{#utc:yyyy-MM-dd}} 只留日期', /^\d{4}-\d{2}-\d{2}$/.test(kv.utc_ymd || ''), kv.utc_ymd);
  check('请求体里的日期同样展开',
    /^\{"d": "\d{4}-\d{2}-\d{2}", "n": 1\}$/.test(kv.date_body || ''), kv.date_body);

  console.log('\n== 摘要 ==');
  const sha = crypto.createHash('sha256').update('abc').digest('hex');
  check('{{#sha256:abc}} 与 crypto 一致', kv.sha256_abc === sha, kv.sha256_abc + ' vs ' + sha);
  const shaEmpty = crypto.createHash('sha256').update('').digest('hex');
  check('{{#sha256:}} 空串也能算', kv.sha256_empty === shaEmpty, kv.sha256_empty);
  const hmac = crypto.createHmac('sha256', SECRET).update('abc').digest('hex');
  check('{{#hmac:demo:abc}} 与 crypto 一致', kv.hmac_abc === hmac, kv.hmac_abc + ' vs ' + hmac);
  const hmacEmpty = crypto.createHmac('sha256', SECRET).update('').digest('hex');
  check('{{#hmac:demo:}} 空载荷也能算', kv.hmac_empty === hmacEmpty, kv.hmac_empty);

  console.log('\n== 嵌套与整行 ==');
  /* 两次 {{#ts}} 是分别取的，跨秒就会差 1，所以用 ±2 秒的容差比对 */
  const nestedTs = Number((kv.nested_ts || '').trim());
  const nestedOk = [-2, -1, 0, 1, 2].some(d =>
    kv.nested === crypto.createHmac('sha256', SECRET).update(String(nestedTs + d)).digest('hex'));
  check('{{#hmac:demo:{ts}}} 里层先展开', nestedOk, kv.nested + ' vs ts=' + nestedTs);
  const wholeOk = [-2, -1, 0, 1, 2].some(d =>
    kv.whole === 'Authorization: Bearer ' +
      crypto.createHmac('sha256', SECRET).update(String(nestedTs + d)).digest('hex'));
  check('整行「Authorization: Bearer …」拼对', wholeOk, kv.whole);
  check('同一行两个 {{#ts}} 都展开', /^\d{10}\d{10}$/.test(kv.nospaced || ''), kv.nospaced);

  console.log('\n== 边界 ==');
  check('未知函数原样保留', kv.unknown === '{{#foo:bar}}', kv.unknown);
  check('未知无冒号变量原样保留', kv.unknown2 === '{{#noColon}}', kv.unknown2);
  check('普通文本不动', kv.literal === 'X-Test: hello world', kv.literal);
  check('不认识的密钥名报错', /^ERR:.*未知的签名密钥名/.test(kv.badkey || ''), kv.badkey);
  check('hmac 缺参数报错', /^ERR:.*hmac 少了参数/.test(kv.badhmac || ''), kv.badhmac);
  check('大写 {{#TS}} 不认识（不误伤）', kv.case === '{{#TS}}', kv.case);
  check('不认识的算法原样保留', kv.sha3 === '{{#sha3:abc}}', kv.sha3);

  console.log('\n== 环境变量 ==');
  check('{{#env:NAME}} 取到环境变量', kv.env === 'hello-env', kv.env);
  check('变量没定义时报错（不给空串）', /^ERR:.*没有定义/.test(kv.env_missing || ''), kv.env_missing);
  check('env 没写变量名报错', /^ERR:.*少了变量名/.test(kv.env_noname || ''), kv.env_noname);
  check('正常值原样进请求头', kv.line_ok === 'X-Ok: hello-env', kv.line_ok);
  check('值里带 CRLF 时拒发（换行注入）', /^ERR:.*换行/.test(kv.line_crlf || ''), kv.line_crlf);

  console.log('\n== 其它摘要算法 ==');
  for (const [k, algo] of [['md5', 'md5'], ['sha1', 'sha1'], ['sha384', 'sha384'], ['sha512', 'sha512']]) {
    const want = crypto.createHash(algo).update('abc').digest('hex');
    check('{{#' + k + ':abc}} 与 crypto 一致', kv[k] === want, kv[k] + ' vs ' + want);
  }
  for (const [k, algo] of [['hmac_md5', 'md5'], ['hmac_sha1', 'sha1'], ['hmac_sha512', 'sha512']]) {
    const want = crypto.createHmac(algo, SECRET).update('abc').digest('hex');
    check('{{#' + k.replace('_', '-') + ':demo:abc}} 与 crypto 一致', kv[k] === want,
      kv[k] + ' vs ' + want);
  }

  console.log('\n== Base64 ==');
  check('{{#base64:abc}} = YWJj', kv.b64 === 'YWJj', kv.b64);
  check('中文按 UTF-8 编码', kv.b64_cn === Buffer.from('中文', 'utf8').toString('base64'), kv.b64_cn);
  check('空串给空串（不报错）', kv.b64_empty === '', JSON.stringify(kv.b64_empty));
  check('base64url 把 + 换成 -', kv.b64url === 'Pz8-', kv.b64url);
  check('base64url 去掉补位 =', kv.b64url_pad === 'YWI', kv.b64url_pad);
  const b64ts = Number((kv.b64_ts_v || '').trim());
  check('{{#base64:{ts}}} 里层先展开', [-2, -1, 0, 1, 2].map(d =>
    Buffer.from(String(b64ts + d), 'utf8').toString('base64')).includes(kv.b64_ts),
    kv.b64_ts + ' vs ts=' + b64ts);

  console.log('\n== 文件（{{#file:…}} 系列）==');
  /* 探针把测试文件写在它自己所在的目录（A_ScriptDir = tmpdir），node 这边读同一批字节做对照 */
  const TD = os.tmpdir();
  const txtBuf = fs.readFileSync(path.join(TD, 't_txt.txt'));
  const binBuf = fs.readFileSync(path.join(TD, 't_bin.png'));

  check('{{#file}} 读出文本（BOM 已剥掉）', kv.f_text === 'hello 中文', kv.f_text);
  check('{{#file}} 默认裁掉尾部换行', kv.f_trimnl === 'token-abc', JSON.stringify(kv.f_trimnl));
  check('{{#file-raw}} 保留尾部换行', kv.f_raw === 'token-abc<LF>', JSON.stringify(kv.f_raw));
  check('UTF-16 文本不被当成二进制', kv.f_u16 === 'utf16 中文', kv.f_u16);
  check('空文件给空串', kv.f_empty === '', JSON.stringify(kv.f_empty));
  check('二进制文件被拒（而不是静默损坏）', /^ERR:这是二进制文件/.test(kv.f_bin), kv.f_bin);
  check('拒的时候提示改用 filebase64', /filebase64/.test(kv.f_bin), kv.f_bin);
  check('不存在的文件报错', /^ERR:文件不存在/.test(kv.f_missing), kv.f_missing);
  check('目录报错', /^ERR:这是个目录/.test(kv.f_dir), kv.f_dir);
  check('空路径报错', /少了文件路径/.test(kv.f_emptyarg), kv.f_emptyarg);

  /* 这两条是 BOM 那个坑的哨兵：FileOpen 在文本模式下会跳过 BOM，
     不用 Seek(0) 的话 base64 和摘要都会少算 2~3 字节，而且不会报错 */
  check('{{#filebase64}} 与 Buffer.toString("base64") 逐字节一致',
    kv.f_b64 === txtBuf.toString('base64'), kv.f_b64 + ' vs ' + txtBuf.toString('base64'));
  check('{{#filebase64}} 二进制（含 0x89）也一致',
    kv.f_b64bin === binBuf.toString('base64'), kv.f_b64bin + ' vs ' + binBuf.toString('base64'));

  check('{{#filehash:sha256}} 与 crypto 一致',
    kv.f_hash === crypto.createHash('sha256').update(txtBuf).digest('hex'), kv.f_hash);
  check('{{#filehash:md5}} 与 crypto 一致',
    kv.f_hashmd5 === crypto.createHash('md5').update(txtBuf).digest('hex'), kv.f_hashmd5);
  check('算法名大小写不敏感（SHA1）',
    kv.f_hashcase === crypto.createHash('sha1').update(txtBuf).digest('hex'), kv.f_hashcase);
  check('未知算法报错', /^ERR:filehash 不认这个算法/.test(kv.f_hashbad), kv.f_hashbad);
  check('filehash 少了路径报错', /^ERR:filehash 少了参数/.test(kv.f_hashnop), kv.f_hashnop);

  check('文件里的 {{# 不再被二次展开', kv.f_guard === '{{#ts}} keep', kv.f_guard);
  check('能内联进 body 中间', kv.f_in_body === '{"p": hello 中文, "n": 1}', kv.f_in_body);
  check('能塞进请求头（尾部换行已裁）', kv.f_in_hdr === 'X-Token: token-abc', kv.f_in_hdr);

  console.log('\n' + (fails ? '请求头动态值：失败 ' + fails + ' 项' : '请求头动态值：全部通过'));
  process.exit(fails ? 1 : 0);
}

main();
