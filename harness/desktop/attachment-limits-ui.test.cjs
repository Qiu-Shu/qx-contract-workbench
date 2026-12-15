const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const overrides = path.join(__dirname, '../node_modules/@deepseek-ai');
const conversation = fs.readFileSync(path.join(overrides, 'dsh-client-ui-conversation/lib/client.js'), 'utf8');
const configured = require('../packaging/payload-config/portable.json').find(row => row.id === 'attachment-local').config;
const region = conversation.slice(conversation.indexOf('function imageSizeText('), conversation.indexOf('function attachmentErrorText(', conversation.indexOf('function imageSizeText(')));
const dictionary = Object.fromEntries([...conversation.matchAll(/"((?:image|attachment)\.[^"]+)":\s*["`]([^"`\n]*)["`]/g)].reverse().map(match => [match[1],match[2]]));
const translate = (key, values) => {
  assert.ok(dictionary[key], key);
  return dictionary[key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
};

test('the configured image quotas and individually finite limits get accurate drop text', () => {
  const describe = vm.runInNewContext(region + ';imageDropLimits');
  const text = limits => describe(translate, limits)?.description;
  assert.equal(text(configured),'图片张数和单张大小不设固定上限');
  assert.equal(text(),undefined);
  assert.equal(text({...configured, maxImagesPerMessage: 8}),'一条消息最多添加 8 张图片');
  assert.equal(text({...configured, maxImageBytes: 512}),'单张图片不能超过 512B');
  assert.equal(text({...configured, maxImagesPerMessage: 2, maxImageBytes: 3 * 1024 * 1024 / 2}),'图片限制：最多 2 张，每张 1.5MB');
  assert.equal(text({...configured, maxImageBytes: 5001, maxMessageImageBytes: 2 * 1024 * 1024}),'单张图片不能超过 5001B · 每条消息的图片合计不超过 2MB');
  assert.equal(text({...configured, maxMessageImageBytes: 65536}),'图片张数和单张大小不设固定上限 · 每条消息的图片合计不超过 64KB');
  assert.equal(text({...configured, maxImagesPerMessage: configured.maxImagesPerMessage - 1, maxImageBytes: configured.maxImageBytes - 1}),
    `图片限制：最多 ${configured.maxImagesPerMessage - 1} 张，每张 ${configured.maxImageBytes - 1}B`);
  assert.match(conversation, /dropLimits:imageDropLimits\(t,imageLimits\)/);
});

test('the attachment overlay displays projected text, honors blocked state and accepts old count/size values', () => {
  const bundle = fs.readFileSync(path.join(overrides, 'dsh-client-ui-attachment/lib/client.js'), 'utf8');
  const start = bundle.indexOf('function dropOverlayLabels(');
  const end = bundle.indexOf('function fileCardLabels(', start);
  const labels = vm.runInNewContext(bundle.slice(start, end) + ';dropOverlayLabels');
  const projected = {description: '图片张数和单张大小不设固定上限'};
  assert.equal(labels(translate, true, projected).desc, projected.description);
  assert.equal(labels(translate, false, projected).desc, undefined);
  assert.equal(labels(translate, true, {count: 4, size: '5MB'}).desc, '图片限制：最多 4 张，每张 5MB');
  assert.equal(labels(translate, true).desc, undefined);
});
