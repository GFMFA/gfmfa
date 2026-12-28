window.dayZero = (() => {
  function iconHome() {
    return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/></svg>`;
  }
  function iconLayers() {
    return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter"><rect x="3" y="3" width="18" height="18" rx="1"/><path d="M9 3v18"/></svg>`;
  }
  function iconLock() {
    return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter"><rect x="4" y="11" width="16" height="10" rx="1"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
  }
  function iconGrid() {
    return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>`;
  }
  function iconFolder() {
    return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter"><path d="M3 6h6l2 2h10v11H3z"/></svg>`;
  }
  function iconFile() {
    return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter"><path d="M14 2H6v20h12V8z"/><path d="M14 2v6h6"/></svg>`;
  }

  function orgMarkSvg(neutral = false) {
    return `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="2.5" fill="${neutral ? "var(--bg-subtle)" : "var(--active-bg)"}" stroke="${neutral ? "var(--border-panel)" : "var(--active-border)"}" stroke-width="1.2"/>
        ${
          neutral
            ? `<path d="M6 6v8M14 6v8M6 10h8" stroke="var(--fg-primary)" stroke-width="1.8" stroke-linecap="square"/>`
            : `<rect x="5" y="5" width="3.8" height="10" fill="var(--accent-link)"/><rect x="11.2" y="5" width="3.8" height="4" fill="var(--accent-link)"/><rect x="11.2" y="11" width="3.8" height="4" fill="var(--accent-link)" opacity="0.55"/>`
        }
      </svg>`;
  }
  const presets = [
    [
      196,
      30,
      10,
      8,
      9,
      "28px 32px",
      15,
      1.82,
      16,
      120,
      85,
      145,
      110,
      140,
      "cubic-bezier(0.2, 0.9, 0.25, 1)",
      "ease-out",
      "scale(0.985) translateY(4px)",
    ],
    [212, 36, 15, 13, 13, "32px 36px", 15.5, 1.9, 22, 0, 75, 0, 75, 75, "linear", "linear", "none"],
  ];
  const names = { plaza: "广场", visual: "视觉与展陈", brand: "品牌手册", all: "全部空间" };
  const icons = { plaza: iconHome, visual: iconLayers, brand: iconLock, all: iconGrid };
  const photos = [
    "./assets/exhibition_poster_flatlay_mockup_1798455378635.jpg",
    "./assets/exhibition_space_golden_hour_1798455375598.jpg",
    "./assets/museum_courtyard_architectural_photo_1798455375173.jpg",
    "./assets/dark_key_still_life_studio_1798455379438.jpg",
  ];
  const photoSubs = ["高调白底实拍", "暖光展厅实拍", "冷调阴天建筑", "暗调材质细节"];
  const files = [
    "01_主视觉打样",
    "02_展厅实拍",
    "2026_展陈主视觉_定稿.pdf",
    "海报白底打样_v3.jpg",
    "展厅午后采光.jpg",
    "中庭混凝土立面.jpg",
    "暗调器物样本.jpg",
  ];
  const titles = [
    "冬日线下展主视觉与材质参考汇集",
    "展厅入口导视尺寸确认",
    "展墙打光与拍摄时间安排",
    "展签文字校对",
    "海报印刷纸张打样记录",
    "展柜尺寸与运输清单",
    "布展当天分工",
    "撤展与物料回收",
  ];
  const summaries = [
    "本帖集中收集本次展陈的平面海报、展厅自然光与建筑立面参考。请直接传图或附网盘链接，便于大家在画廊和表格视图里横向核对色温与材质。",
    "入口导视宽 60 厘米，请核对安装位置。",
    "下午 3 点到展厅，先拍西侧展墙。",
    "请核对展签上的年份和单位。",
    "请记录纸张克重与印刷批次。",
    "请按展柜编号核对装箱尺寸。",
    "上午 9 点在展厅入口集合。",
    "请将可复用的展板按尺寸登记。",
  ];
  const source =
    '<a href="https://www.metmuseum.org/art/collection" target="_blank" rel="noopener noreferrer">网页链接 ↗</a>';
  files.push("现场平面图_04.png");
  const sampleReplies = [
    {
      id: 2,
      author: "陈序",
      time: "11:40",
      text: "回应 #1 的材质方向，四张参考图按海报、展厅、中庭和器物排序。第二张拍于下午 3 点，可以对照展墙在自然光下的颜色。",
      images: [0, 1, 2, 3],
      refs: [1, 5],
      attachment: 2,
    },
    {
      id: 3,
      author: "周明",
      time: "13:05",
      text: "去年布展用的是 220 g 非涂布美术纸，建议用同一批纸再打一次样。",
      inactive: true,
    },
  ];
  const orders = ["最早在前 ▾", "最新在前 ▾", "按回复分组 ▾"];
  const spaces = (cls = "", all = true) =>
    Object.keys(names)
      .filter((k) => all || k !== "all")
      .map(
        (k) =>
          `<button class="${cls}" data-space="${k}" aria-label="${names[k]}" title="${names[k]}">${icons[k]()}<span>${names[k]}</span></button>`,
      )
      .join("");
  function webLink(r) {
    return r?.url
      ? `<a target="_blank" rel="noopener noreferrer" href="${escapeText(r.url)}">网页链接 ↗</a>`
      : "";
  }
  function media(r) {
    return (r?.images ? gallery(r.images) : "") + webLink(r);
  }
  const escapeText = (s) =>
    s
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const copy = (i) =>
    `<button class="dialog-trigger copy-drive-btn" data-action="复制到网盘" data-file="${i}">复制到网盘</button>`;
  const refs = (r) =>
    r.refs
      ? `<div class="row wrap chip-bar">${r.refs.map((i) => `<button class="micro-cap" data-screen="drive">${i < 2 ? iconFolder() : iconFile()}${escapeText(files[i])}</button>`).join("")}</div>`
      : "";
  const byline = (r) =>
    `<b>${r.author}</b>${r.inactive ? '<span class="micro-cap">已停用</span>' : ""}<span class="font-mono-meta micro-cap">#${r.id}</span><span class="font-mono-meta">今天 ${r.time}</span>`;
  function gallery(images) {
    return `<div class="gallery">${images.map((i) => `<figure><button class="lightbox-trigger" data-photo="${i}"><img class="photo" src="${photos[i]}" alt="${escapeText(files[i + 3])}"></button><figcaption><span class="cap-name">${escapeText(files[i + 3])}</span><span class="cap-sub">${photoSubs[i] || ""}</span></figcaption></figure>`).join("")}</div>`;
  }
  function prose(text, replies) {
    return escapeText(text).replace(/#(\d+)/g, (match, id) =>
      +id === 1 || replies.some((r) => r.id === +id)
        ? `<button class="cite-ref font-mono-meta" data-cite="${id}">${match}</button>`
        : match,
    );
  }
  function upload(r) {
    if (r.done)
      return (
        '<div class="row file wrap"><span class="micro-cap">' +
        iconFile() +
        files[7] +
        "</span>" +
        copy(7) +
        "</div>"
      );
    if (r.busy)
      return '<div class="notice muted">正在上传现场平面图_04.png<div class="progress"></div></div>';
    return '<div class="row wrap notice error between"><span>上传失败：现场平面图_04.png 未完成上传，请检查网络后重试。</span><button id="retry-upload-btn">重试上传</button></div>';
  }
  function reactions(r) {
    r.votes ??= [false, false];
    return ["收到", "参考确认"]
      .map(
        (name, i) =>
          '<button class="micro-cap reaction-btn" data-vote="' +
          i +
          '" aria-pressed="' +
          r.votes[i] +
          '">' +
          name +
          " " +
          (2 - i + Number(r.votes[i])) +
          "</button>",
      )
      .join("");
  }
  function entry(r, replies) {
    return `<article class="entry ${r.inactive ? "is-inactive" : ""}" id="reply-${r.id}">
  <div class="row meta wrap">${byline(r)}${r.inactive ? '<span class="end muted">该成员已停用，无法回复</span>' : `<button class="end link" data-action="回复" data-reply="${r.id}">回复</button>`}</div>
  <p class="prose">${prose((r.parent ? `回复 #${r.parent}：` : "") + r.text, replies)}</p>
  ${r.images ? gallery(r.images) : ""}
  ${
    r.attachment
      ? `<div class="row file wrap">${iconFile()}${files[r.attachment]}<span class="end muted font-mono-meta">8.4 MB</span>${copy(r.attachment)}</div>
  <div class="row wrap chip-bar">${source}${refs(r)}</div>
  <div class="row mt-3" id="reactions">${reactions(r)}</div>
  <div id="upload" aria-live="polite">${upload(r)}</div>`
      : webLink(r)
  }
 </article>`;
  }
  function renderRows(replies, filter) {
    const key = filter.trim().toLowerCase();
    const rows = replies.filter((r) =>
      [
        r.text,
        r.author,
        r.time,
        `#${r.id}`,
        r.url ? `网页链接 ${r.url}` : "",
        ...(r.images || []).map((i) => files[i + 3]),
        ...(r.refs || []).map((i) => files[i]),
        r.attachment ? `网页链接 ${files[r.attachment]}` : "",
        r.inactive ? "已停用" : "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(key),
    );
    return (
      rows
        .map(
          (r) => `<tr><td><div class="row meta wrap">${byline(r)}</div></td>
  <td><div>${escapeText(r.text)}</div>${r.images ? `<div class="row wrap thumb-row">${r.images.map((i) => `<img class="thumb" src="${photos[i]}" alt="${escapeText(files[i + 3])}">`).join("")}${r.attachment ? source : ""}</div>${refs(r)}` : ""}${webLink(r)}</td>
  <td><button class="link" style="white-space:nowrap" data-jump="${r.id}">回到 #${r.id}</button></td></tr>`,
        )
        .join("") || '<tr><td colspan="3">没有匹配的回复</td></tr>'
    );
  }
  function renderSpec(variant, isReduced) {
    const [w, h, , , , , b, l] = presets[variant - 1];
    const a = variant === 1;
    return [
      [
        "就地操作",
        `侧栏 ${w} px · 行高 ${h} px · 正文 ${b} px / ${l.toFixed(2)}`,
        a ? "滑动指示条 145 ms，回复区展开 150 ms" : "指示条立即切换，回复区淡入 80 ms",
      ],
      [
        "锚定浮层",
        "排序、帖内引用、移动端空间切换",
        a ? "上移起点 −4 px，120 ms 复位" : "仅淡入 75 ms",
      ],
      ["聚焦对话框", "复制到网盘、发新帖", a ? "从 98.5% 放大，140 ms" : "仅淡入 75 ms"],
      [
        "看图与定位",
        "方向键翻图，返回所属回复",
        a ? "顶边与左边高亮 900 ms" : "静态底色淡出 800 ms",
      ],
    ]
      .map(
        ([title, detail, motion]) =>
          "<div><strong>" +
          title +
          "</strong>" +
          detail +
          "<br>" +
          (isReduced ? "已减弱动态" : motion) +
          "</div>",
      )
      .join("");
  }
  function driveItems(copies, grid) {
    const items = [0, 1, 2, 3, 4, 5, 6, ...copies].sort((a, b) => Number(a >= 2) - Number(b >= 2));
    return items
      .map((i) => {
        const icon = i < 2 ? iconFolder() : iconFile();
        return `<div class="drive-row row wrap between">
   ${grid ? (photos[i - 3] ? `<img class="photo" src="${photos[i - 3]}" alt="${escapeText(files[i])}">` : `<div class="tile">${icon}</div>`) : ""}
   <span class="row">${icon}${escapeText(files[i])}</span>
   <div class="row actions"><button data-action="发新帖" data-file="${i}">分享到帖子</button>${copy(i)}</div></div>`;
      })
      .join("");
  }
  return {
    iconFolder,
    iconFile,
    orgMarkSvg,
    presets,
    names,
    spaces,
    escapeText,
    refs,
    gallery,
    upload,
    entry,
    renderRows,
    media,
    renderSpec,
    driveItems,
    photos,
    photoSubs,
    files,
    titles,
    summaries,
    sampleReplies,
    orders,
  };
})();
