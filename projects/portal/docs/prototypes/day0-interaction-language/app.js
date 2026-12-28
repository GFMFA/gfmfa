const {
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
} = window.dayZero;
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const stage = $("#specimen-stage"),
  rail = $(".craft-rail"),
  nav = $(".rail-nav"),
  hover = $("#rail-hover-pill");
const fine = matchMedia("(hover: hover) and (pointer: fine)"),
  reduce = matchMedia("(prefers-reduced-motion: reduce)"),
  narrow = matchMedia("(max-width: 720px)");
const state = {
  variant: 1,
  screen: "post",
  space: "visual",
  post: "讨论",
  drive: "列表",
  order: 0,
  vp: "desktop",
  simReduced: false,
  simTouch: false,
  filter: "",
  retried: false,
};
const config = () => presets[state.variant - 1];
const reduced = () => reduce.matches || state.simReduced;
const mobile = () => state.vp === "mobile" || narrow.matches;
const canHover = () => fine.matches && !state.simTouch && !mobile();
$("#org").insertAdjacentHTML("afterbegin", orgMarkSvg());
nav.insertAdjacentHTML("beforeend", spaces("rail-item"));
const tell = (event) => {
  const p = config();
  $("#proto-telemetry").textContent = `${event} · 行距 ${p[7].toFixed(2)} · 图距 ${p[8]} px`;
};
function animate(el, from, ms, easing = "ease-out") {
  el.getAnimations()
    .filter((a) => a.id === "feedback")
    .forEach((a) => {
      a.cancel();
    });
  if (!ms || reduced()) return;
  const end = { opacity: 1 };
  if (from.height) end.height = `${el.offsetHeight}px`;
  el.animate([from, end], { duration: ms, easing, id: "feedback" });
}
function snap(pill) {
  if (state.variant === 2) animate(pill, { opacity: 0 }, 75);
}
function hideHover() {
  hover
    .getAnimations()
    .filter((a) => a.id === "feedback")
    .forEach((a) => {
      a.cancel();
    });
  hover.style.opacity = "0";
}
function glide(item) {
  if (!canHover() || !item) return hideHover();
  const y = `translate3d(0, ${item.offsetTop}px, 0)`;
  if (hover.style.transform !== y) snap(hover);
  Object.assign(hover.style, { transform: y, height: `${item.offsetHeight}px`, opacity: "1" });
  tell(`hover ${reduced() ? 0 : config()[9]}ms`);
}
nav.onmouseover = (e) => glide(e.target.closest(".rail-item"));
nav.onmouseleave = hideHover;
window.addEventListener("blur", hideHover);
function align() {
  for (const tabs of $$(".tabs")) {
    const active = tabs.querySelector(".is-active"),
      pill = tabs.firstElementChild;
    if (!active?.offsetWidth) continue;
    const x = `translate3d(${active.offsetLeft}px, 0, 0)`;
    if (pill.style.transform !== x) snap(pill);
    pill.style.width = `${active.offsetWidth}px`;
    pill.style.transform = x;
  }
}
function select(selector, key, value) {
  for (const b of $$(selector)) {
    const on = b.dataset[key] === value;
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-pressed", on);
    if (key === "space") b.classList.toggle("craft-active", on);
  }
}
for (const p of $$(".tabs>div")) p.classList.add("craft-active");
function controls() {
  $("#btn-spec").setAttribute("aria-expanded", !$("#spec-panel").hidden);
  const on = [
    `scr-${state.screen}`,
    `mode-${stage.dataset.mode}`,
    `vp-${state.vp}`,
    state.simTouch && "toggle-touch",
    state.simReduced && "toggle-reduced",
    !$("#spec-panel").hidden && "btn-spec",
  ];
  for (const b of $$(".controls button:not(#more-controls,#btn-bg-refresh)")) {
    b.setAttribute("aria-pressed", on.includes(b.id) || b.dataset.scheme === stage.dataset.scheme);
  }
}
function setup() {
  dismiss();
  hideHover();
  stage.classList.toggle("mobile", mobile());
  stage.classList.toggle("sim-touch", state.simTouch);
  stage.classList.toggle("sim-reduced", state.simReduced);
  if (reduced())
    stage
      .getAnimations({ subtree: true })
      .filter((a) => a.id === "feedback")
      .forEach((a) => {
        a.cancel();
      });
  $("#specimen-shell").style.width = state.vp === "mobile" ? "375px" : "100%";
  const [w, h, s, f, c, p, b, l, g, m, o, t, , , e] = config();
  for (const [k, v] of Object.entries({
    rail: `${w}px`,
    item: `${mobile() ? 44 : h}px`,
    scan: `${s}px`,
    file: `${f}px`,
    cell: `${c}px`,
    sheet: p,
    body: `${b}px`,
    leading: l,
    gap: `${g}px`,
    hover: `${m}ms`,
    fade: `${o}ms`,
    slide: `${t}ms`,
    curve: e,
  }))
    stage.style.setProperty(`--${k}`, v);
  $("#spec-panel").innerHTML = renderSpec(state.variant, reduced());
  controls();
  align();
  tell(`hover ${canHover() && !reduced() ? m : 0}ms`);
}
function preset(n) {
  state.variant = n % 2 === 1 ? 1 : 2;
  stage.dataset.scheme = state.variant === 1 ? "a" : "b";
  if (state.variant === 2)
    stage
      .getAnimations({ subtree: true })
      .filter((a) => a.id === "feedback" || a.transitionProperty === "transform")
      .forEach((a) => {
        a.cancel();
      });
  $("#proto-label").textContent = `方案 ${stage.dataset.scheme.toUpperCase()}`;
  setup();
  try {
    const url = new URL(location.href);
    url.searchParams.set("variant", stage.dataset.scheme);
    history.replaceState(null, "", url);
  } catch {}
}
$(".rail-toggle-btn").onclick = (e) => {
  const folded = rail.classList.toggle("folded");
  e.currentTarget.textContent = folded ? "展开" : "收起";
  e.currentTarget.setAttribute("aria-expanded", !folded);
  hideHover();
  animate(nav, { opacity: state.variant === 2 ? 0.25 : 0 }, config()[12]);
  align();
  tell(`rail ${reduced() ? 0 : config()[12]}ms`);
};
for (const q of [narrow, reduce, fine]) q.addEventListener("change", setup);
new ResizeObserver(align).observe($("main"));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && popup) {
    e.preventDefault();
    dismiss(true);
    return;
  }
  if (
    e.target.closest("input,textarea,select,[contenteditable]") ||
    e.altKey ||
    e.metaKey ||
    e.ctrlKey
  )
    return;
  if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
    e.preventDefault();
    if (box.open) return step(e.key === "ArrowLeft" ? -1 : 1);
    preset(state.variant + (e.key === "ArrowLeft" ? -1 : 1));
  }
});

const threads = new Map(),
  sharedFiles = new Map(),
  postedIn = new Map();
let replies = sampleReplies;
function thread(i) {
  const key = `${state.space}:${i}`;
  if (!threads.has(key)) threads.set(key, i === 0 ? structuredClone(sampleReplies) : []);
  return threads.get(key);
}
let current = 0,
  previous = "post",
  page = "";
const copies = { visual: [], brand: [], plaza: [] };
function tableRows() {
  $("tbody").innerHTML = renderRows(replies, state.filter);
}
function postView() {
  composer.hidden = state.post !== "讨论" || !draftKey;
  select(".vtab-btn", "vtab", state.post);
  const content = $("#post-content");
  $("#order-btn").hidden = state.post !== "讨论";
  $("#order-btn").textContent = orders[state.order];
  if (!replies.length && state.post === "讨论") {
    content.innerHTML = '<div class="cue">暂无回复</div>';
  } else if (state.post === "讨论") {
    const sorted = replies.slice();
    if (state.order === 1) sorted.reverse();
    if (state.order === 2) {
      const root = (r) => (r.parent ? root(replies.find((x) => x.id === r.parent)) : r.id);
      sorted.sort((a, b) => root(a) - root(b));
    }
    content.innerHTML = sorted
      .map(
        (r) =>
          (state.order === 2 && !r.parent ? `<div class="cue">#${r.id} · ${r.author}</div>` : "") +
          entry(r, replies),
      )
      .join("");
  } else if (state.post === "画廊") {
    content.innerHTML =
      gallery(replies.flatMap((r) => r.images || [])) +
      `<div class="cue">另有 ${replies.filter((r) => !r.images).length} 条无图回复</div>`;
  } else {
    content.innerHTML =
      '<div class="bar"><input id="table-filter" placeholder="筛选本帖回复" aria-label="筛选本帖回复"></div><table><thead><tr><th>成员 / 时间</th><th>回复</th><th></th></tr></thead><tbody></tbody></table>';
    $("#table-filter").value = state.filter;
    $("#table-filter").oninput = (e) => {
      state.filter = e.target.value;
      tableRows();
    };
    tableRows();
  }
  align();
}
function driveView() {
  select(".dtab-btn", "dtab", state.drive);
  const grid = state.drive === "网格";
  const content = $("#drive-content");
  content.classList.toggle("drive-grid", grid);
  content.innerHTML = driveItems(copies[state.space], grid);
  align();
}
function show(screen) {
  dismiss();
  if (draftKey !== `${state.space}:${current}`) resetReply();
  state.screen = screen;
  replies = thread(current);
  const space = names[state.space];
  $("#current-space").textContent = space;
  select(".rail-item", "space", state.space);
  $("#post").hidden = screen !== "post";
  $("#space").hidden = !["list", "drive", "manage"].includes(screen);
  $("#secondary").hidden = screen !== "secondary";
  if (screen === "post") {
    $("#back-list").textContent = space;
    $("h1").textContent = titles[current];
    $("#opening").innerHTML = escapeText(summaries[current]) + media(openMedia.get(current));
    if (!current)
      $("#opening").insertAdjacentHTML(
        "beforeend",
        ' 实拍见 <button class="cite-ref font-mono-meta" data-cite="2">#2</button>。',
      );
    $("#post-head-pin").hidden = current !== 0;
    if (sharedFiles.has(current))
      $("#opening").insertAdjacentHTML("beforeend", refs({ refs: [sharedFiles.get(current)] }));
    postView();
  } else if (screen === "secondary") {
    $("#secondary").innerHTML =
      `<button class="link" data-screen="${previous}">← 返回</button><h1>${page}</h1>` +
      {
        常用空间: `${spaces("listing")}<button class="listing" data-page="成员">成员</button>`,
        全部空间: spaces("listing", false),
        成员: ["林知行", "陈序", "周明 · 已停用"]
          .map((n) => `<div class="listing">${n}</div>`)
          .join(""),
        个人资料: '林知行<button class="link" data-page="成员">成员</button>',
        动态: `<button class="listing" data-jump="2">${titles[0]} · 回复 #2</button><button class="listing" data-jump="3">${titles[0]} · 回复 #3</button>`,
      }[page];
  } else {
    $("#space-title").textContent = space;
    select(".space-tab", "stab", screen === "list" ? "posts" : screen);
    $("#new-post").hidden = screen !== "list";
    $("#drive").hidden = screen !== "drive";
    $("#list-content").hidden = screen === "drive";
    if (screen === "drive") {
      $("#breadcrumb").textContent = `${space} / 展陈资料`;
      driveView();
    } else
      $("#list-content").innerHTML =
        screen === "manage"
          ? '<button class="listing" data-page="成员">成员 →</button>'
          : titles
              .map((t, i) =>
                postedIn.has(i) && postedIn.get(i) !== state.space
                  ? ""
                  : `<button class="listing" data-open="${i}"><span class="row">${i ? "" : '<span class="pin">置顶</span>'}${escapeText(t)}</span><span class="muted">${i ? "昨天" : "今天"} · ${thread(i).length} 条回复</span></button>`,
              )
              .join("");
  }
  align();
  controls();
}
function jump(id) {
  state.post = "讨论";
  show("post");
  const row = $(`#reply-${id}`);
  if (!row) return;
  row.classList.add("arrival-flash");
  setTimeout(() => row.classList.remove("arrival-flash"), state.variant === 1 ? 900 : 800);
  row.scrollIntoView({ block: row.offsetHeight > innerHeight * 0.75 ? "start" : "center" });
  row.setAttribute("tabindex", "-1");
  row.focus({ preventScroll: true });
}

const box = $("#hq-lightbox"),
  dialog = $("#hq-dialog");
function openModal(el) {
  const p = config();
  el.showModal();
  animate(el, p[16] === "none" ? { opacity: 0 } : { opacity: 0, transform: p[16] }, p[13], p[15]);
  tell(`modal ${reduced() ? 0 : p[13]}ms`);
}
for (const modal of [box, dialog]) {
  modal.onclick = (e) => {
    if (e.target !== modal) return;
    const r = modal.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      modal.close();
  };
}
let popup, anchor, leaveTimer, receiptTimer, photoIndex, draftKey, parentId, pending;
const composer = $("#inline-composer"),
  input = $("#reply-text"),
  openMedia = new Map();
const capture =
  '<div class="capture"><input type="file" accept="image/*" aria-label="选择图片"><input type="url" placeholder="来源网址（可选）" aria-label="来源网址" pattern="https?://.+"></div>';
$("#photo-fields").innerHTML = capture;
photos.push(null);
function readMedia(container) {
  if (container.hidden) return {};
  const image = container.querySelector("[type=file]").files[0];
  const url = container.querySelector("[type=url]").value;
  if (!image) return { url };
  const id = photos.push(URL.createObjectURL(image)) - 1;
  files.push(image.name);
  photoSubs[id] = "现场上传";
  return { images: [id], url };
}
function resetReply() {
  composer.reset();
  composer.hidden = true;
  $("#photo-fields").hidden = true;
  $("#photo-mode").setAttribute("aria-pressed", "false");
  for (const field of $$("#photo-fields input")) field.disabled = true;
  draftKey = null;
}
function reply(id) {
  if (state.post !== "讨论") {
    state.post = "讨论";
    postView();
  }
  parentId = Number(id) || undefined;
  draftKey = `${state.space}:${current}`;
  const owner = replies.find((r) => r.id === parentId);
  $("#reply-target").textContent = owner ? `正在回复：#${owner.id} · ${owner.author}` : "写回复";
  $('[data-insert="2"]').hidden = !replies.length;
  const opening = composer.hidden;
  composer.hidden = false;
  if (opening) {
    if (state.variant === 1)
      animate(composer, { height: "0px", opacity: 0, transform: "translateY(6px)" }, 150);
    else animate(composer, { opacity: 0 }, 80);
  }
  input.focus({ preventScroll: true });
  composer.scrollIntoView({ block: "nearest" });
  setTimeout(() => {
    if (!composer.hidden && document.activeElement === input)
      composer.scrollIntoView({ block: "nearest" });
  }, 155);
}
composer.onsubmit = (e) => {
  e.preventDefault();
  if (!input.value.trim()) return input.focus();
  replies.push({
    id: replies.length + 2,
    author: "林知行",
    time: "刚刚",
    parent: parentId,
    text: input.value.trim(),
    ...readMedia($("#photo-fields")),
  });
  resetReply();
  jump(replies.length + 1);
};
function compose(data) {
  const file = Number(data.file),
    isCopy = data.action === "复制到网盘";
  $("#dialog-title").textContent = data.action;
  $("#confirm").textContent = isCopy ? "确认复制" : "发布帖子";
  $("#fields").innerHTML =
    (files[file]
      ? '<div class="row micro-cap">' +
        (file < 2 ? iconFolder() : iconFile()) +
        escapeText(files[file]) +
        "</div>"
      : "") +
    (isCopy
      ? `<label for="target">目标空间</label><select id="target">${Object.keys(copies)
          .filter((k) => file >= 2 || k === state.space)
          .map(
            (k) =>
              `<option value="${k}" ${k === state.space ? "selected" : ""}>${names[k]}</option>`,
          )
          .join("")}</select>
 <span class="muted">${file < 2 ? "文件夹仅支持在当前空间内复制。" : ""}将在目标空间的“展陈资料”中创建副本，原件不变。</span>`
      : `<span class="muted">${names[state.space]} / 帖子</span><input required id="post-title" placeholder="标题" aria-label="标题"><textarea rows="5" id="post-body" placeholder="正文" aria-label="正文" required></textarea><button type="button" id="new-mode" class="micro-cap" aria-pressed="false">传图附来源</button><div id="new-media" hidden></div>`);
  $("#hq-dialog form").onsubmit = (e) => {
    e.preventDefault();
    if (isCopy) {
      const target = $("#target").value;
      copies[target].push(file);
      if (state.screen === "drive") driveView();
      $("#receipt").textContent = `已复制到 ${names[target]} / 展陈资料`;
      $("#receipt").hidden = false;
      clearTimeout(receiptTimer);
      receiptTimer = setTimeout(() => {
        $("#receipt").hidden = true;
      }, 1800);
    } else {
      const title = $("#post-title").value.trim(),
        body = $("#post-body").value.trim();
      if (!title || !body) return;
      current = titles.push(title) - 1;
      summaries.push(body);
      openMedia.set(current, readMedia($("#new-media")));
      postedIn.set(current, state.space);
      if (files[file]) sharedFiles.set(current, file);
      state.post = "讨论";
      show("post");
    }
    dialog.close();
    if (!isCopy) stage.scrollIntoView();
  };
  openModal(dialog);
}
function photoOwner() {
  return replies.find((r) => r.images?.includes(photoIndex))?.id || 1;
}
function browse(index) {
  const group = photoGroup();
  photoIndex = group.includes(index) ? index : group[0];
  $("#full-photo").src = photos[photoIndex];
  $("#full-photo").alt = files[photoIndex + 3];
  $("#caption").textContent =
    group.indexOf(photoIndex) +
    1 +
    " / " +
    group.length +
    "　" +
    files[photoIndex + 3] +
    " · " +
    photoSubs[photoIndex];
  $("#lightbox-jump").textContent = `回到 #${photoOwner()} 讨论`;
}
function photoGroup() {
  return [...(openMedia.get(current)?.images || []), ...replies.flatMap((r) => r.images || [])];
}
function step(delta) {
  const group = photoGroup();
  browse(group[(group.indexOf(photoIndex) + delta + group.length) % group.length]);
}
function dismiss(focus = false) {
  clearTimeout(leaveTimer);
  if (!popup) return;
  popup.hidden = true;
  anchor.setAttribute("aria-expanded", "false");
  if (focus) anchor.focus({ preventScroll: true });
  popup = anchor = null;
}
function position() {
  if (!popup) return;
  if (!anchor.isConnected || !anchor.offsetWidth) return dismiss();
  const r = anchor.getBoundingClientRect(),
    bounds = stage.getBoundingClientRect();
  const above = popup.id === "cite-popover",
    width = popup.offsetWidth,
    height = popup.offsetHeight;
  const x = above ? r.left + r.width / 2 - width / 2 : r.right - width;
  const y = above ? r.top - height - 6 : r.bottom + 6;
  popup.style.left = `${Math.max(bounds.left + 6, Math.min(x, bounds.right - width - 6))}px`;
  popup.style.top = `${Math.max(4, Math.min(y, innerHeight - height - 4))}px`;
}
function pop(button, id, html) {
  clearTimeout(leaveTimer);
  if (anchor === button) return;
  dismiss();
  anchor = button;
  popup = $(`#${id}-popover`);
  popup.innerHTML = html;
  popup.hidden = false;
  button.setAttribute("aria-expanded", "true");
  position();
  if (state.variant === 1)
    animate(popup, { opacity: 0, transform: "translateY(-4px) scale(0.985)" }, 120);
  else animate(popup, { opacity: 0 }, 75);
}
function cite(b) {
  const id = +b.dataset.cite;
  const r =
    id === 1
      ? { author: "林知行", time: "10:15", text: summaries[current] }
      : replies.find((x) => x.id === id);
  pop(
    b,
    "cite",
    '<div class="muted">' +
      r.author +
      " · #" +
      id +
      " · 今天 " +
      r.time +
      '</div><p class="my-2">' +
      escapeText(r.text.slice(0, 86)) +
      '</p><button class="link" data-jump="' +
      id +
      '">跳转至 #' +
      id +
      "</button>",
  );
}
stage.addEventListener("pointerover", (e) => {
  if (!canHover() || e.pointerType === "touch") return;
  if (e.target.closest(".cite-ref")) cite(e.target.closest(".cite-ref"));
  if (e.target.closest("#cite-popover")) clearTimeout(leaveTimer);
});
stage.addEventListener("pointerout", (e) => {
  if (canHover() && e.pointerType !== "touch" && e.target.closest(".cite-ref,#cite-popover")) {
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => {
      if (popup?.id === "cite-popover" && !popup.contains(document.activeElement)) dismiss();
    }, 200);
  }
});
document.addEventListener(
  "click",
  (e) => {
    if (popup && !popup.contains(e.target) && !anchor.contains(e.target)) dismiss();
  },
  true,
);
window.addEventListener("scroll", position);
window.addEventListener("resize", position);
function handle(b, d) {
  if (d.cite) {
    cite(b);
    if (b.matches(":focus-visible")) popup.querySelector("button").focus();
    return true;
  }
  if (d.order) {
    state.order = +d.order;
    dismiss(true);
    postView();
    return true;
  }
  if (d.vote) {
    const votes = replies[0].votes,
      i = +d.vote;
    votes[i] = !votes[i];
    b.setAttribute("aria-pressed", votes[i]);
    b.textContent = `${["收到", "参考确认"][i]} ${2 - i + Number(votes[i])}`;
    return true;
  }
  if (d.insert) {
    input.setRangeText(`#${d.insert} `, input.selectionStart, input.selectionEnd, "end");
    input.focus();
    return true;
  }
  if (["写回复", "回复"].includes(d.action)) {
    reply(d.reply);
    return true;
  }
  if (b === anchor) {
    dismiss();
    return true;
  }
  return handleButton(b);
}
function toggleMedia(b) {
  const area = $(b.id === "new-mode" ? "#new-media" : "#photo-fields");
  if (!area.children.length) area.innerHTML = capture;
  area.hidden = !area.hidden;
  for (const field of area.querySelectorAll("input")) field.disabled = area.hidden;
  b.setAttribute("aria-pressed", !area.hidden);
  if (area.id === "photo-fields") composer.scrollIntoView({ block: "nearest" });
}
function retryUpload() {
  const r = replies[0];
  r.busy = true;
  $("#upload").innerHTML = upload(r);
  setTimeout(() => {
    r.done = true;
    if (replies[0] === r && $("#upload")) $("#upload").innerHTML = upload(r);
  }, 380);
}
function handleButton(b) {
  switch (b.id) {
    case "order-btn":
      pop(
        b,
        "sort",
        orders
          .map(
            (s, i) =>
              '<button data-order="' +
              i +
              '">' +
              s.slice(0, -2) +
              (state.order === i ? '<span class="end">✓</span>' : "") +
              "</button>",
          )
          .join(""),
      );
      break;
    case "mobile-space-btn":
      pop(b, "mobile-space", spaces());
      break;
    case "proto-dock-toggle":
      b.textContent = $("#proto-switcher").classList.toggle("docked") ? "展开" : "收起";
      break;
    case "cancel-reply":
      resetReply();
      break;
    case "new-mode":
    case "photo-mode":
      toggleMedia(b);
      break;
    case "retry-upload-btn":
      retryUpload();
      break;
    case "lb-prev":
      step(-1);
      break;
    case "lb-next":
      step(1);
      break;
    default:
      return false;
  }
  if (popup && b.matches(":focus-visible")) popup.querySelector("button").focus();
  return true;
}
function navigate(d) {
  if (d.space) {
    if (d.space === "all") {
      if (state.screen !== "secondary") previous = state.screen;
      page = "全部空间";
      show("secondary");
      select(".rail-item", "space", "all");
    } else {
      state.space = d.space;
      current = 0;
      show("list");
    }
  } else if (d.page) {
    if (state.screen !== "secondary") previous = state.screen;
    page = d.page;
    show("secondary");
  } else if (d.stab || d.screen) {
    show(d.screen || (d.stab === "posts" ? "list" : d.stab));
  } else if (d.vtab) {
    state.post = d.vtab;
    postView();
  } else if (d.dtab) {
    state.drive = d.dtab;
    driveView();
  } else if (d.open) {
    current = +d.open;
    state.post = "讨论";
    show("post");
  } else if (d.jump) {
    if (state.screen === "secondary") current = 0;
    jump(+d.jump);
  } else if (d.photo) {
    browse(+d.photo);
    openModal(box);
  } else if (d.action) compose(d);
  else return false;
  return true;
}
function control(b) {
  switch (b.id) {
    case "more-controls":
      b.setAttribute("aria-expanded", $(".controls").classList.toggle("open"));
      break;
    case "proto-prev":
      preset(state.variant - 1);
      break;
    case "proto-next":
      preset(state.variant + 1);
      break;
    case "scr-post":
    case "scr-list":
    case "scr-drive":
      show(b.id.slice(4));
      break;
    case "mode-dark":
    case "mode-light":
      stage.dataset.mode = b.id.slice(5);
      controls();
      break;
    case "vp-mobile":
    case "vp-desktop":
      state.vp = b.id.slice(3);
      setup();
      break;
    case "toggle-touch":
      state.simTouch = !state.simTouch;
      setup();
      break;
    case "toggle-reduced":
      state.simReduced = !state.simReduced;
      setup();
      break;
    case "btn-spec":
      $("#spec-panel").hidden = !$("#spec-panel").hidden;
      controls();
      break;
    case "lightbox-close":
      box.close();
      break;
    case "lightbox-jump":
      box.close();
      jump(photoOwner());
      break;
    case "dialog-close":
      dialog.close();
      break;
    case "btn-bg-refresh":
      pending = { current, space: state.space };
      $("#bg-refresh-cue").hidden = false;
      break;
    case "bg-refresh-cue":
      b.hidden = true;
      current = pending.current;
      state.space = pending.space;
      replies = thread(current);
      replies.push({
        id: replies.length + 2,
        author: "陈序",
        time: "刚刚",
        text: "已确认纸样，明天上午送到展厅。",
      });
      jump(replies.length + 1);
      break;
  }
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const d = b.dataset;
  if (handle(b, d)) return;
  if (b.classList.contains("preset-btn")) return preset(d.scheme === "a" ? 1 : 2);
  if (!navigate(d)) control(b);
  if (d.vtab || d.stab || d.dtab) tell(`tab ${reduced() ? 0 : config()[11]}ms`);
});
preset(new URLSearchParams(location.search).get("variant") === "b" ? 2 : 1);
show("post");
