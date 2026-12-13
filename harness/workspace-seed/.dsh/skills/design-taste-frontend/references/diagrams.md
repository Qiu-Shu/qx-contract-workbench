# 事实关系与时间线

Taste Skill 2.5.1 的关系图按 JSON 数据绘制。只有关系或先后次序确有出处且图能帮助阅读时才使用。简单时间顺序可用有序列表，四列法律风险表保留表头和行列关系。用相邻文字或表格列出相同信息，供打印、无脚本和读屏场景查看。

单文件报告可以把本目录所指的 `assets/diagrams/diagram.css` 和 `assets/diagrams/diagram.js` 的内容分别内联到 `<style>` 和 `<script type="module">`，在模块末尾调用 `auto(document)`。报告采用内联 JSON，不依赖预设文件或第三方图标。不要在原始材料的字符串里拼 HTML 或脚本，将其作为文本节点或正确编码的 JSON 传入。以下占位词仅演示字段，成稿使用已核对的材料内容。

```html
<div class="dg" data-diagram style="height:280px">
  <script type="application/json">
    {"layout":"timeline","alt":"两项已核对事件的时间顺序","ground":"none",
     "motion":{"pulse":"none"},"steps":[{"label":"事件一","sub":"日期一"},{"label":"事件二","sub":"日期二"}]}
  </script>
</div>
```

独立网页可保留 `assets/diagrams/` 的目录结构，在本地服务器上加载该目录的 `diagram.css` 和模块 `mount.js`。随包的 `timeline-onboarding`、`free-approval` 是排版样例，图标已省去。不要把示例数据写进客户文件。单文件使用上面的内联数据。

| 表达内容 | 布局 |
|---|---|
| 事件的先后关系 | `timeline` |
| 一项事实与分支 | `tree` |
| 多项来源汇入同一事项 | `fanin` |
| 自行指定节点与边 | `free` |

精确数值比较可用保留的 `assets/charts.js`。在它载入后用 `Charts.bars(element, {labels, values, format})` 绘制柱形图，或用 `Charts.line(element, {labels, series, format})` 绘制折线。将本地脚本内联后即可离线使用。图题、图注和出处按报告模板保留。
