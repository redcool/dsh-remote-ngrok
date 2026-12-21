'use strict';

/**
 * Web AG 免费微软神经网络语音朗读（Edge TTS）后端模块
 *
 * - 零新增 npm 依赖：自动探测本机已安装 edge-tts 的 Python（如 D:\Program Files\Python311\python.exe 或 PATH 中的 python）
 * - 内置轻量 Markdown 清洗器（剔除标题符号/加粗/URL/代码块/表格竖线，提升中文小说与文档听感）
 * - 直接从 Python stdout 内存流式输出 MP3（零磁盘临时文件 + windowsHide: true + 内存 LRU 缓存）
 */

const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural';
const SAFE_VOICE_RE = /^[a-zA-Z]{2,3}-[A-Z]{2}(?:-[a-zA-Z0-9]+){1,4}$/;
const MAX_SPEAK_CHARS = 2600;
const MAX_CACHE_ITEMS = 40;
const MAX_CACHE_TOTAL_BYTES = 12 * 1024 * 1024;

const CURATED_VOICES = Object.freeze([
  { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓（女 · 温暖自然 · 推荐）', lang: 'zh-CN' },
  { id: 'zh-CN-YunjianNeural', label: '云健（男 · 沉稳旁白 · 小说推荐）', lang: 'zh-CN' },
  { id: 'zh-CN-YunxiNeural', label: '云希（男 · 清朗年轻）', lang: 'zh-CN' },
  { id: 'zh-CN-XiaoyiNeural', label: '晓伊（女 · 活泼清晰）', lang: 'zh-CN' },
  { id: 'zh-CN-YunyangNeural', label: '云扬（男 · 专业播音）', lang: 'zh-CN' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北（女 · 东北话）', lang: 'zh-CN' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮（女 · 陕西话）', lang: 'zh-CN' },
  { id: 'zh-TW-HsiaoChenNeural', label: '曉臻（女 · 台湾国语）', lang: 'zh-TW' },
  { id: 'en-US-JennyNeural', label: 'Jenny（English · Female）', lang: 'en-US' },
  { id: 'en-US-GuyNeural', label: 'Guy（English · Male）', lang: 'en-US' },
]);

const PY_STREAM_SCRIPT = [
  'import asyncio, sys, edge_tts',
  'voice = sys.argv[1]',
  'rate = sys.argv[2]',
  'text = sys.stdin.read()',
  'async def main():',
  '    c = edge_tts.Communicate(text, voice=voice, rate=rate)',
  '    async for chunk in c.stream():',
  '        if chunk.get("type") == "audio":',
  '            sys.stdout.buffer.write(chunk["data"])',
  '    sys.stdout.buffer.flush()',
  'asyncio.run(main())',
].join('\n');

/**
 * 将 Markdown / 纯文本清洗为适合自然朗读的口语文本：
 * - 去掉 YAML frontmatter、代码围栏、HTML 标签、Markdown 符号与链接 URL
 * - 保留文字正文与自然断句标点
 */
function cleanMarkdownForSpeech(raw) {
  let s = String(raw || '').replace(/\r\n/g, '\n');
  // 去掉开头 YAML frontmatter
  s = s.replace(/^---\n[\s\S]*?\n---\n?/, '');
  // 去掉围栏代码块（用极简提示替代或直接略过）
  s = s.replace(/```[\s\S]*?```/g, '\n（略过一段代码）\n');
  // 去掉 HTML 注释与标签
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<\/?[a-zA-Z][^>\n]*>/g, '');
  // 图片 ![alt](url) -> 去掉 URL，仅留有意义的短 alt
  s = s.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt) => {
    const a = String(alt || '').trim();
    return a && a.length <= 24 ? ('（图片：' + a + '）') : '';
  });
  // 链接 [text](url) -> 只念 text
  s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  // 裸 URL -> 去掉避免逐字母念出
  s = s.replace(/https?:\/\/[^\s)）>]+/g, '');
  // 表格分隔线行 |---|---| -> 删除
  s = s.replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{0,}:?\s*$/gm, '');
  // 表格数据行 | a | b | -> a，b
  s = s.replace(/^\s*\|(.+)\|\s*$/gm, (_, row) =>
    row.split('|').map((c) => c.trim()).filter(Boolean).join('，')
  );
  // 标题/引用/无序列表前缀符号
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  s = s.replace(/^\s*>\s?/gm, '');
  s = s.replace(/^\s*[-*+]\s+(?:\[[ xX]\]\s*)?/gm, '');
  // 水平分隔线
  s = s.replace(/^\s*(?:[-*_]\s*){3,}$/gm, '');
  // 行内强调与行内代码反引号
  s = s.replace(/`([^`]+)`/g, '$1');
  s = s.replace(/(\*\*|__|\*|~~)/g, '');
  // 收敛空白
  s = s.replace(/[ \t]+/g, ' ');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

function normalizeRate(rawRate) {
  if (typeof rawRate === 'string') {
    const s = rawRate.trim();
    if (/^[+-]\d{1,3}%$/.test(s)) {
      const n = Number(s.slice(0, -1));
      const clamped = Math.max(-50, Math.min(100, n));
      return (clamped >= 0 ? '+' : '') + clamped + '%';
    }
    const mult = Number(s.replace(/x$/i, ''));
    if (Number.isFinite(mult) && mult > 0) {
      const pct = Math.round((mult - 1) * 100);
      const clamped = Math.max(-50, Math.min(100, pct));
      return (clamped >= 0 ? '+' : '') + clamped + '%';
    }
  } else if (typeof rawRate === 'number' && Number.isFinite(rawRate) && rawRate > 0) {
    const pct = Math.round((rawRate - 1) * 100);
    const clamped = Math.max(-50, Math.min(100, pct));
    return (clamped >= 0 ? '+' : '') + clamped + '%';
  }
  return '+0%';
}

function normalizeVoice(rawVoice) {
  const v = String(rawVoice || '').trim();
  if (v && SAFE_VOICE_RE.test(v)) return v;
  return DEFAULT_VOICE;
}

function createTtsService(opts) {
  const o = opts || {};
  const spawnFn = o.spawnFn || cp.spawn;
  const execFileSyncFn = o.execFileSyncFn || cp.execFileSync;
  const wrapCommandFn = typeof o.wrapCommandFn === 'function' ? o.wrapCommandFn : null;
  const log = typeof o.log === 'function' ? o.log : () => {};
  const timeoutMs = Math.max(3000, Number(o.timeoutMs) || 25000);

  let cachedPythonBin = undefined;
  const audioCache = new Map(); // hash -> Buffer
  let audioCacheBytes = 0;

  function resolvePythonBin() {
    if (cachedPythonBin !== undefined) return cachedPythonBin;
    const candidates = [];
    const envPy = String(o.pythonBin || process.env.EDGE_TTS_PYTHON || '').trim();
    if (envPy) candidates.push(envPy);
    if (process.platform === 'win32') {
      candidates.push('D:\\Program Files\\Python311\\python.exe');
      candidates.push('C:\\Python311\\python.exe');
      candidates.push('python');
      candidates.push('py');
    } else {
      candidates.push('python3');
      candidates.push('python');
    }
    for (const cand of candidates) {
      if (!cand) continue;
      if (cand.includes(path.sep) || cand.includes('/')) {
        try {
          if (!fs.existsSync(cand)) continue;
        } catch (e) { continue; }
      }
      try {
        const probeArgs = cand === 'py' ? ['-3', '-c', 'import edge_tts'] : ['-c', 'import edge_tts'];
        const launch = (!o.execFileSyncFn && wrapCommandFn)
          ? wrapCommandFn(cand, probeArgs)
          : { command: cand, args: probeArgs };
        execFileSyncFn(launch.command, launch.args, {
          encoding: 'utf8',
          timeout: 4000,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        cachedPythonBin = cand;
        return cachedPythonBin;
      } catch (e) {}
    }
    cachedPythonBin = '';
    return '';
  }

  function putCache(key, buf) {
    if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > 3 * 1024 * 1024) return;
    if (audioCache.has(key)) {
      audioCacheBytes -= audioCache.get(key).length;
      audioCache.delete(key);
    }
    while (audioCache.size >= MAX_CACHE_ITEMS || (audioCacheBytes + buf.length) > MAX_CACHE_TOTAL_BYTES) {
      const oldest = audioCache.keys().next().value;
      if (oldest === undefined) break;
      audioCacheBytes -= audioCache.get(oldest).length;
      audioCache.delete(oldest);
    }
    audioCache.set(key, buf);
    audioCacheBytes += buf.length;
  }

  function getStatus() {
    const pyBin = resolvePythonBin();
    return {
      ok: true,
      available: Boolean(pyBin),
      engine: 'edge-tts',
      defaultVoice: DEFAULT_VOICE,
      voices: CURATED_VOICES,
      pythonBin: pyBin ? path.basename(pyBin) : '',
    };
  }

  function synthesize(params) {
    const p = params || {};
    const voice = normalizeVoice(p.voice);
    const rate = normalizeRate(p.rate);
    const rawText = String(p.text || '');
    const cleaned = p.cleanMarkdown === false ? rawText.trim() : cleanMarkdownForSpeech(rawText);
    if (!cleaned) {
      const err = new Error('清洗后无可朗读正文内容');
      err.statusCode = 400;
      return Promise.reject(err);
    }
    const text = cleaned.length > MAX_SPEAK_CHARS ? cleaned.slice(0, MAX_SPEAK_CHARS) : cleaned;
    const cacheKey = crypto.createHash('sha256').update(voice + '\0' + rate + '\0' + text).digest('hex');
    if (audioCache.has(cacheKey)) {
      const hit = audioCache.get(cacheKey);
      // 刷新 LRU 顺序
      audioCache.delete(cacheKey);
      audioCache.set(cacheKey, hit);
      return Promise.resolve({ audio: hit, contentType: 'audio/mpeg', cached: true, voice, rate, chars: text.length });
    }

    const pyBin = resolvePythonBin();
    if (!pyBin) {
      const err = new Error('本机未检测到已安装 edge-tts 的 Python 环境（可执行 pip install edge-tts）');
      err.statusCode = 503;
      return Promise.reject(err);
    }

    return new Promise((resolve, reject) => {
      const baseArgs = (pyBin === 'py' ? ['-3'] : []).concat(['-c', PY_STREAM_SCRIPT, voice, rate]);
      const launch = wrapCommandFn ? wrapCommandFn(pyBin, baseArgs) : { command: pyBin, args: baseArgs };
      let proc;
      try {
        proc = spawnFn(launch.command, launch.args, {
          env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }),
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch (spawnErr) {
        const err = new Error('启动 edge-tts 进程失败：' + (spawnErr && spawnErr.message));
        err.statusCode = 500;
        reject(err);
        return;
      }

      const chunks = [];
      let errText = '';
      let settled = false;
      const finishErr = (msg, code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const e = new Error(msg);
        e.statusCode = code || 502;
        reject(e);
      };

      const timer = setTimeout(() => {
        try { proc.kill(); } catch (e) {}
        finishErr('edge-tts 语音合成超时（>' + Math.round(timeoutMs / 1000) + 's）', 504);
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      proc.stdout.on('data', (c) => {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      });
      proc.stderr.on('data', (c) => {
        if (errText.length < 1000) errText += c.toString('utf8');
      });
      proc.on('error', (e) => {
        finishErr('edge-tts 执行出错：' + (e && e.message), 502);
      });
      proc.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const audio = Buffer.concat(chunks);
        if (code !== 0 || audio.length === 0) {
          const detail = errText.trim().split(/\r?\n/).slice(-3).join(' | ');
          log('[tts] edge-tts failed code=' + code + ' detail=' + detail.slice(0, 200));
          const e = new Error('edge-tts 合成失败' + (detail ? ('：' + detail.slice(0, 180)) : '（返回空音频）'));
          e.statusCode = 502;
          reject(e);
          return;
        }
        putCache(cacheKey, audio);
        resolve({ audio, contentType: 'audio/mpeg', cached: false, voice, rate, chars: text.length });
      });

      try {
        proc.stdin.end(text, 'utf8');
      } catch (e) {
        finishErr('写入 edge-tts 输入流失败：' + (e && e.message), 500);
      }
    });
  }

  return {
    getStatus,
    synthesize,
    cleanMarkdownForSpeech,
  };
}

module.exports = {
  DEFAULT_VOICE,
  CURATED_VOICES,
  cleanMarkdownForSpeech,
  normalizeRate,
  normalizeVoice,
  createTtsService,
};
