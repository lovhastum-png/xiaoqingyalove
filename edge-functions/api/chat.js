var API_KEYS = (typeof process !== 'undefined' && process.env && process.env.ZHIPU_API_KEYS || '').split(',').filter(function(k) { return k.trim(); });
var API_URL = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
var MODEL = 'glm-4-flash';

var busyKeys = {};

function acquireKey() {
  for (var i = 0; i < API_KEYS.length; i++) {
    if (!busyKeys[i]) {
      busyKeys[i] = true;
      return i;
    }
  }
  return -1;
}

function releaseKey(i) {
  delete busyKeys[i];
}

export async function onRequestPost(context) {
  var body;
  try {
    body = await context.request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'content-type': 'application/json' }
    });
  }

  var messages = Array.isArray(body.messages) ? body.messages : [];
  if (messages.length === 0) {
    return new Response(JSON.stringify({ error: 'No messages provided' }), {
      status: 400,
      headers: { 'content-type': 'application/json' }
    });
  }

  var memory = typeof body.memory === 'string' && body.memory ? body.memory : '';
  if (memory && messages.length > 0 && messages[0].role === 'system') {
    messages[0] = {
      role: 'system',
      content: '【关于和你聊天的人，你记得这些事】\n' + memory + '\n\n' + messages[0].content
    };
  }

  var idx = acquireKey();
  if (idx === -1) {
    return new Response(JSON.stringify({ error: 'busy', hint: '所有 API 通道正忙，请稍等重试' }), {
      status: 429,
      headers: { 'content-type': 'application/json' }
    });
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
      return new Response(JSON.stringify({ error: 'AI API error: ' + resp.status, detail: errText }), {
        status: resp.status,
        headers: { 'content-type': 'application/json' }
      });
    }

    var data = await resp.json();
    var reply = data.choices && data.choices[0]
      ? data.choices[0].message.content
      : '嗯…刚才走神了，你再说一遍？';

    return new Response(JSON.stringify({ reply: reply }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Internal server error', detail: e.message }), {
      status: 500,
      headers: { 'content-type': 'application/json' }
    });
  } finally {
    releaseKey(idx);
  }
}
