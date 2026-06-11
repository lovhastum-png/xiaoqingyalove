var express = require('express');

// ========== 安全配置 ==========
var TIMESTAMP_TOLERANCE = 5 * 60 * 1000; // 时间戳容忍范围：5分钟
var IP_RATE_LIMIT_WINDOW = 60 * 1000; // IP 限流窗口：1分钟
var IP_RATE_LIMIT_MAX = 30; // 单 IP 每分钟最多请求数

// IP 请求计数器
var ipRequestCounts = {};

// 清理过期的 IP 计数（每分钟执行一次）
setInterval(function() {
  var now = Date.now();
  var keys = Object.keys(ipRequestCounts);
  for (var i = 0; i < keys.length; i++) {
    if (now - ipRequestCounts[keys[i]].firstRequest > IP_RATE_LIMIT_WINDOW) {
      delete ipRequestCounts[keys[i]];
    }
  }
}, 60 * 1000);

// 请求来源白名单
var ALLOWED_ORIGINS = [
  'http://localhost',
  'http://127.0.0.1',
  'https://xiaoqingyalove-xiaoqingya-love-d8fmxvq5e87fd247.webapps.tcloudbase.com'
];

// ========== 安全验证中间件 ==========
function verifyRequest(req, res, next) {
  var clientIP = req.headers['x-forwarded-for'] || req.connection.remoteAddress || 'unknown';

  // 1. IP 频率限制
  if (!ipRequestCounts[clientIP]) {
    ipRequestCounts[clientIP] = { count: 0, firstRequest: Date.now() };
  }
  ipRequestCounts[clientIP].count++;
  if (ipRequestCounts[clientIP].count > IP_RATE_LIMIT_MAX) {
    console.log('[安全] IP 限流:', clientIP);
    return res.status(429).json({ error: '服务繁忙，请稍后再试' });
  }

  // 2. 来源验证（Referer 或 Origin）
  var referer = req.headers['referer'] || req.headers['origin'] || '';
  var isAllowedOrigin = false;
  for (var i = 0; i < ALLOWED_ORIGINS.length; i++) {
    if (referer.indexOf(ALLOWED_ORIGINS[i]) === 0) {
      isAllowedOrigin = true;
      break;
    }
  }
  if (!isAllowedOrigin && referer) {
    console.log('[安全] 来源拒绝:', referer);
    return res.status(403).json({ error: '请求未授权' });
  }

  // 3. 时间戳验证（防重放攻击）
  var timestamp = req.body._ts;
  if (timestamp) {
    var tsNum = parseInt(timestamp, 10);
    if (!isNaN(tsNum) && Math.abs(Date.now() - tsNum) > TIMESTAMP_TOLERANCE) {
      console.log('[安全] 时间戳过期');
      return res.status(400).json({ error: '请求已失效' });
    }
  }

  next();
}

var API_KEYS = (process.env.ZHIPU_API_KEYS || '').split(',').filter(function(k) { return k.trim(); });
if (API_KEYS.length === 0) {
  console.warn('[警告] 未设置 ZHIPU_API_KEYS 环境变量，服务器代理模式将不可用');
}
var API_URL = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
var MODEL = 'glm-4-flash';

var busyKeys = {};

function acquireKey() {
  for (var i = 0; i < API_KEYS.length; i++) {
    if (!busyKeys[i]) { busyKeys[i] = true; return i; }
  }
  return -1;
}

function releaseKey(i) {
  delete busyKeys[i];
}

var app = express();
app.use(express.json());

app.use(function (req, res, next) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

app.post('/api/chat', verifyRequest, async function (req, res) {
  var messages = Array.isArray(req.body.messages) ? req.body.messages : [];
  if (messages.length === 0) {
    return res.status(400).json({ error: 'No messages provided' });
  }

  var memory = typeof req.body.memory === 'string' && req.body.memory ? req.body.memory : '';
  if (memory && messages.length > 0 && messages[0].role === 'system') {
    messages[0] = {
      role: 'system',
      content: '【关于和你聊天的人，你记得这些事】\n' + memory + '\n\n' + messages[0].content
    };
  }

  var idx = acquireKey();
  if (idx === -1) {
    return res.status(429).json({ error: 'busy', hint: '所有 API 通道正忙，请稍等重试' });
  }

  try {
    var resp = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + API_KEYS[idx]
      },
      body: JSON.stringify({
        model: MODEL,
        messages: messages,
        temperature: 0.9,
        max_tokens: 400
      })
    });

    if (!resp.ok) {
      var errText = await resp.text();
      return res.status(resp.status).json({ error: 'AI API error: ' + resp.status, detail: errText });
    }

    var data = await resp.json();
    var reply = data.choices && data.choices[0]
      ? data.choices[0].message.content
      : '嗯…刚才走神了，你再说一遍？';

    res.json({ reply: reply });
  } catch (e) {
    res.status(500).json({ error: 'Internal server error', detail: e.message });
  } finally {
    releaseKey(idx);
  }
});

// ========== 流式输出端点 ==========
app.post('/api/chat/stream', verifyRequest, async function (req, res) {
  var messages = Array.isArray(req.body.messages) ? req.body.messages : [];
  if (messages.length === 0) {
    return res.status(400).json({ error: 'No messages provided' });
  }

  var memory = typeof req.body.memory === 'string' && req.body.memory ? req.body.memory : '';
  if (memory && messages.length > 0 && messages[0].role === 'system') {
    messages[0] = {
      role: 'system',
      content: '【关于和你聊天的人，你记得这些事】\n' + memory + '\n\n' + messages[0].content
    };
  }

  var idx = acquireKey();
  if (idx === -1) {
    return res.status(429).json({ error: 'busy', hint: '所有 API 通道正忙，请稍等重试' });
  }

  // 设置 SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  try {
    var resp = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + API_KEYS[idx]
      },
      body: JSON.stringify({
        model: MODEL,
        messages: messages,
        temperature: 0.9,
        max_tokens: 400,
        stream: true
      })
    });

    if (!resp.ok) {
      var errText = await resp.text();
      res.write('data: ' + JSON.stringify({ error: true, message: '请求失败' }) + '\n\n');
      res.end();
      return;
    }

    var reader = resp.body.getReader();
    var decoder = new TextDecoder();
    var buffer = '';

    while (true) {
      var result = await reader.read();
      if (result.done) break;

      buffer += decoder.decode(result.value, { stream: true });
      var lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (line.indexOf('data:') === 0) {
          var data = line.substring(5).trim();
          if (data === '[DONE]') {
            res.write('data: [DONE]\n\n');
          } else {
            try {
              var json = JSON.parse(data);
              var content = json.choices && json.choices[0] && json.choices[0].delta && json.choices[0].delta.content;
              if (content) {
                res.write('data: ' + JSON.stringify({ content: content }) + '\n\n');
              }
            } catch (e) {
              // 解析失败，跳过
            }
          }
        }
      }
    }

    res.end();
  } catch (e) {
    res.write('data: ' + JSON.stringify({ error: true, message: '连接中断' }) + '\n\n');
    res.end();
  } finally {
    releaseKey(idx);
  }
});

app.get('/api/health', function (req, res) {
  res.json({ status: 'ok', time: Date.now() });
});

var PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', function () {
  console.log('清雅 API 服务已启动，端口: ' + PORT);
});

// ========== 小说创作系统 API 代理 ==========
// 此端点仅转发用户自己的 API 请求，不使用服务器密钥
app.post('/api/novel/chat', async function (req, res) {
  var apiUrl = req.body.apiUrl;
  var apiKey = req.body.apiKey;
  var model = req.body.model;
  var messages = req.body.messages;
  var temperature = typeof req.body.temperature === 'number' ? req.body.temperature : 0.8;
  var max_tokens = typeof req.body.max_tokens === 'number' ? req.body.max_tokens : 2000;

  if (!apiUrl || !apiKey || !model || !messages) {
    return res.status(400).json({ error: '缺少必要参数：apiUrl, apiKey, model, messages' });
  }

  // 只允许已知的 API 地址，防止滥用
  var allowedUrls = [
    'https://api.deepseek.com/v1/chat/completions',
    'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
  ];
  if (allowedUrls.indexOf(apiUrl) === -1) {
    return res.status(403).json({ error: '不支持的 API 地址' });
  }

  try {
    var resp = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey
      },
      body: JSON.stringify({
        model: model,
        messages: messages,
        temperature: temperature,
        max_tokens: max_tokens
      })
    });

    if (!resp.ok) {
      var errText = await resp.text();
      return res.status(resp.status).json({ error: 'LLM API error: ' + resp.status, detail: errText });
    }

    var data = await resp.json();
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: 'Proxy request failed', detail: e.message });
  }
});

module.exports = app;
