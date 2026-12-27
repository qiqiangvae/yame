import assert from 'node:assert/strict';
import { parseReleaseNotes, renderInline } from '../src/lib/releaseNotes';

const body = [
  '这一版把更新流程从头做了一遍。',
  '下载有进度，安装一次点击。',
  '',
  '## 新功能',
  '- 标签页键盘导航：`⌃Tab` 循环、`⌘1`–`⌘9` 直达',
  '- yame-cli 可以新建、改名、复制环境',
  '  并从 `.env` 导入',
  '- 更新日志面板',
  '',
  '## 优化',
  '- 长流程的步骤列表在面板内滚动',
  '- 更新：[下载有进度](https://github.com/qiqiangvae/yame/releases)',
  '',
  '## 修复',
  '- 不再丢掉后写入的那份',
  '',
  '## 安装',
  '把 `Yame.app` 拖进 Applications。',
  '- 这一条属于「安装」节，必须被丢掉',
  '',
].join('\n');

const parsed = parseReleaseNotes(body);

// 三节解析 + 丢掉「安装」节 + intro 提取
assert.deepEqual(
  parsed.sections.map((section) => section.title),
  ['新功能', '优化', '修复'],
);
assert.equal(
  parsed.intro,
  '这一版把更新流程从头做了一遍。\n下载有进度，安装一次点击。',
);
assert.deepEqual(parsed.sections[0].items, [
  '标签页键盘导航：`⌃Tab` 循环、`⌘1`–`⌘9` 直达',
  // 续行拼接
  'yame-cli 可以新建、改名、复制环境 并从 `.env` 导入',
  '更新日志面板',
]);
assert.deepEqual(parsed.sections[1].items, [
  '长流程的步骤列表在面板内滚动',
  '更新：[下载有进度](https://github.com/qiqiangvae/yame/releases)',
]);
assert.deepEqual(parsed.sections[2].items, ['不再丢掉后写入的那份']);

// 没有 intro、没有三节的正文得到空结果
assert.deepEqual(parseReleaseNotes(''), { intro: '', sections: [] });
assert.deepEqual(parseReleaseNotes('## 安装\n- 拖进 Applications'), {
  intro: '',
  sections: [],
});
// 章节标题两侧空白不影响匹配；空章节不留空壳
const spaced = parseReleaseNotes('## 新功能  \n- 一条\n\n## 优化\n\n## 其它\n- x');
assert.deepEqual(spaced.sections, [{ title: '新功能', items: ['一条'] }]);
// 没有标题的裸列表也能读，标题为空串
assert.deepEqual(parseReleaseNotes('- 只有一条').sections, [
  { title: '', items: ['只有一条'] },
]);

/** Flattens renderInline output into `[type, payload]` pairs for assertions. */
function shape(text: string) {
  return renderInline(text).map((node) =>
    typeof node === 'string'
      ? ['text', node]
      : [String((node as { type: unknown }).type), JSON.stringify((node as { props: unknown }).props)],
  );
}

// 行内 code / 加粗 / 链接
const inline = renderInline('用 `code` 和 **加粗**，见 [文档](https://yame.dev/docs)。');
assert.equal(inline.length, 7);
assert.deepEqual(shape('用 `code` 和 **加粗**，见 [文档](https://yame.dev/docs)。'), [
  ['text', '用 '],
  ['code', '{"children":"code"}'],
  ['text', ' 和 '],
  ['strong', '{"children":"加粗"}'],
  ['text', '，见 '],
  [
    'a',
    '{"href":"https://yame.dev/docs","target":"_blank","rel":"noreferrer","children":"文档"}',
  ],
  ['text', '。'],
]);
// 纯文本原样返回；非 http(s) 链接保持字面量
assert.deepEqual(renderInline('没有标记'), ['没有标记']);
assert.deepEqual(renderInline('[坏链接](javascript:alert(1))'), ['[坏链接](javascript:alert(1))']);

console.log('release notes ok');