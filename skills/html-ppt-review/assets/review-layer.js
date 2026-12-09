(() => {
  if (window.__reviewLayerInit) return;
  window.__reviewLayerInit = true;

  const CONFIG = Object.assign({
    slideSelector: '',
    gotoSlide: '',
    storagePrefix: 'html-ppt-review-v1',
    stateEndpoint: '/api/review-state'
  }, window.HTML_PPT_REVIEW || {});

  const A_KEY = CONFIG.storagePrefix + '-annotations::' + location.pathname;
  const E_KEY = CONFIG.storagePrefix + '-edits::' + location.pathname;
  const EDITBAR_POS_KEY = CONFIG.storagePrefix + '-editbar-pos';
  const STATE_ENDPOINT = CONFIG.stateEndpoint || '';

  let slides = [];
  const toolbar = document.getElementById('review-toolbar');
  const editbar = document.getElementById('review-editbar');
  const sidebar = document.getElementById('review-sidebar');
  const annoList = document.getElementById('review-anno-list');
  const popover = document.getElementById('review-popover');
  const popText = document.getElementById('review-pop-text');
  const modal = document.getElementById('review-modal');
  const modalTitle = document.getElementById('review-modal-title');
  const modalText = document.getElementById('review-modal-text');
  const toastEl = document.getElementById('review-toast');
  const exportMenu = document.getElementById('review-export-menu');
  const editBtn = document.getElementById('review-edit-btn');
  const annotateBtn = document.getElementById('review-annotate-btn');
  const exitPresentBtn = document.getElementById('review-exit-present');

  const sizeButtons = [...editbar.querySelectorAll('[data-size]')];
  const swatches = [...editbar.querySelectorAll('[data-color]')];
  const boldBtn = editbar.querySelector('[data-action="bold"]');

  let annotations = loadJSON(A_KEY, []);
  let edits = loadJSON(E_KEY, {});
  let editing = false;
  let selectedBlock = null;
  let pendingRange = null;
  let modalSave = null;
  let saveTimer = 0;
  let toolbarTimer = 0;
  let lastSlide = currentIndex();
  let serverReady = false;
  let serverSyncTimer = 0;
  let serverClearedAt = 0;

  const INLINE_TAGS = new Set([
    'SPAN', 'STRONG', 'EM', 'B', 'I', 'BR', 'CODE', 'SMALL', 'SUP', 'SUB', 'MARK', 'U', 'S'
  ]);
  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'IMG', 'CANVAS', 'VIDEO', 'AUDIO',
    'IFRAME', 'INPUT', 'TEXTAREA', 'BUTTON', 'SELECT', 'OPTION'
  ]);

  const blockMap = new Map();

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const value = JSON.parse(raw);
      return value && typeof value === 'object' ? value : fallback;
    } catch (err) {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      toast('本地存储不可用：导出仍可用，但刷新会丢失');
    }
    if (serverReady && (key === A_KEY || key === E_KEY)) scheduleServerSync();
  }

  function mergeAnnotations(localList, serverList, clearedAt) {
    const merged = new Map();
    const local = (localList || []).filter(item => !clearedAt || (Number(item.ts) || 0) > clearedAt);
    [...local, ...(serverList || [])].forEach(item => {
      if (!item || !item.id) return;
      const previous = merged.get(item.id);
      if (!previous || (Number(item.ts) || 0) >= (Number(previous.ts) || 0)) {
        merged.set(item.id, item);
      }
    });
    return [...merged.values()];
  }

  function mergeEdits(localEdits, serverEdits, clearedAt) {
    const merged = {};
    Object.entries(localEdits || {}).forEach(([id, record]) => {
      if (!record) return;
      if (clearedAt && (Number(record.ts) || 0) <= clearedAt) return;
      merged[id] = record;
    });
    Object.entries(serverEdits || {}).forEach(([id, record]) => {
      if (!record) return;
      if (!merged[id] || (Number(record.ts) || 0) >= (Number(merged[id].ts) || 0)) {
        merged[id] = record;
      }
    });
    return merged;
  }

  async function loadServerState() {
    if (!STATE_ENDPOINT) return null;
    try {
      const response = await fetch(STATE_ENDPOINT, { cache: 'no-store' });
      if (!response.ok) return null;
      const data = await response.json();
      if (!data || typeof data !== 'object') return null;
      return {
        annotations: Array.isArray(data.annotations) ? data.annotations : [],
        edits: data.edits && typeof data.edits === 'object' ? data.edits : {},
        clearedAt: Number(data.clearedAt) || 0
      };
    } catch (err) {
      return null;
    }
  }

  async function pushServerState(options = {}) {
    if (!serverReady || !STATE_ENDPOINT) return;
    try {
      const serverState = options.skipMerge ? null : await loadServerState();
      if (serverState) {
        serverClearedAt = Number(serverState.clearedAt) || 0;
        annotations = mergeAnnotations(annotations, serverState.annotations, serverClearedAt);
        edits = mergeEdits(edits, serverState.edits, serverClearedAt);
        try {
          localStorage.setItem(A_KEY, JSON.stringify(annotations));
          localStorage.setItem(E_KEY, JSON.stringify(edits));
        } catch (err) {
          // localStorage may be unavailable; server state still works.
        }
        renderSidebar();
        renderHighlights();
      }
      await fetch(STATE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ annotations, edits, updatedAt: Date.now(), clearedAt: serverClearedAt })
      });
    } catch (err) {
      // Keep working offline; localStorage already has the current state.
    }
  }

  function scheduleServerSync() {
    if (!serverReady) return;
    clearTimeout(serverSyncTimer);
    serverSyncTimer = setTimeout(pushServerState, 250);
  }

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toastEl.classList.remove('is-visible'), 2400);
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function escapeHTML(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function stripHTML(html) {
    const box = document.createElement('div');
    box.innerHTML = html || '';
    box.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
    return (box.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function detectSlides() {
    const selectors = CONFIG.slideSelector ? [CONFIG.slideSelector] : [
      '#deck > .slide',
      '.deck > .slide',
      '.slides > .slide',
      '.slider > .slide',
      'section.slide',
      '[data-slide]'
    ];
    for (const selector of selectors) {
      let list;
      try {
        list = [...document.querySelectorAll(selector)];
      } catch (err) {
        continue;
      }
      list = list.filter(el => !el.closest('#review-layer-ui, #overview'));
      if (list.length > 1) return list;
    }
    return [...document.querySelectorAll('main > section, body > section')]
      .filter(el => !el.closest('#review-layer-ui, #overview'));
  }

  function clampIndex(index) {
    return Math.max(0, Math.min(slides.length - 1, index));
  }

  function currentIndex() {
    if (!slides.length) return 0;
    const exposed = Number(window.__currentSlideIndex);
    if (Number.isFinite(exposed)) return clampIndex(exposed);

    for (const cls of ['is-active', 'active', 'current', 'visible', 'show']) {
      const found = slides.findIndex(slide => slide.classList.contains(cls));
      if (found >= 0) return found;
    }

    const aria = slides.findIndex(slide => slide.getAttribute('aria-hidden') === 'false');
    if (aria >= 0) return aria;

    let best = 0;
    let bestScore = Infinity;
    slides.forEach((slide, index) => {
      const rect = slide.getBoundingClientRect();
      if (!rect.width && !rect.height) return;
      const dx = rect.left + rect.width / 2 - window.innerWidth / 2;
      const dy = rect.top + rect.height / 2 - window.innerHeight / 2;
      const score = dx * dx + dy * dy;
      if (score < bestScore) {
        bestScore = score;
        best = index;
      }
    });
    return best;
  }

  function gotoSlide(index) {
    if (!slides.length) return;
    const target = clampIndex(index);
    if (CONFIG.gotoSlide && typeof window[CONFIG.gotoSlide] === 'function') {
      window[CONFIG.gotoSlide](target);
      return;
    }
    for (const name of ['go', 'goTo', 'goToSlide', 'showSlide', 'setSlide']) {
      if (typeof window[name] === 'function') {
        window[name](target);
        return;
      }
    }
    slides[target].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }

  function slideTitle(slide) {
    if (!slide) return '';
    if (slide.dataset.reviewOriginalTitle) return slide.dataset.reviewOriginalTitle;
    const el = slide.querySelector('h1, h2, blockquote, .h-hero, .h-xl');
    const text = (el ? el.textContent : '').replace(/\s+/g, ' ').trim();
    return text.slice(0, 64) || ('第 ' + (slides.indexOf(slide) + 1) + ' 页');
  }

  function rememberSlideTitles() {
    slides.forEach((slide, index) => {
      if (slide.dataset.reviewOriginalTitle) return;
      const el = slide.querySelector('h1, h2, blockquote, .h-hero, .h-xl');
      const text = (el ? el.textContent : '').replace(/\s+/g, ' ').trim();
      slide.dataset.reviewOriginalTitle = text.slice(0, 64) || ('第 ' + (index + 1) + ' 页');
    });
  }

  function pageLabel(index) {
    return '第 ' + (index + 1) + ' 页 · ' + slideTitle(slides[index]);
  }

  function showToolbar(sticky) {
    toolbar.classList.add('is-visible');
    clearTimeout(toolbarTimer);
    if (!sticky) {
      toolbarTimer = setTimeout(() => {
        if (!toolbar.matches(':hover') && !editing) toolbar.classList.remove('is-visible');
      }, 2600);
    }
  }

  // ---------- draggable edit toolbar ----------
  let editbarDrag = null;

  function clampEditbar(left, top) {
    const rect = editbar.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    return {
      left: Math.min(Math.max(8, left), maxLeft),
      top: Math.min(Math.max(8, top), maxTop)
    };
  }

  function placeEditbar(left, top) {
    const pos = clampEditbar(left, top);
    editbar.style.left = pos.left + 'px';
    editbar.style.top = pos.top + 'px';
    editbar.style.right = 'auto';
    editbar.style.transform = 'none';
  }

  function restoreEditbarPosition() {
    let pos = null;
    try {
      pos = JSON.parse(localStorage.getItem(EDITBAR_POS_KEY) || 'null');
    } catch (err) {
      pos = null;
    }
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      placeEditbar(pos.left, pos.top);
    }
  }

  function saveEditbarPosition() {
    try {
      const rect = editbar.getBoundingClientRect();
      localStorage.setItem(EDITBAR_POS_KEY, JSON.stringify({ left: rect.left, top: rect.top }));
    } catch (err) {
      // Position persistence is optional.
    }
  }

  function endEditbarDrag(event) {
    if (!editbarDrag) return;
    if (event && editbarDrag.id !== undefined && event.pointerId !== editbarDrag.id) return;
    editbarDrag = null;
    editbar.classList.remove('is-dragging');
    saveEditbarPosition();
  }

  editbar.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    if (event.target.closest('button, input, label')) return;
    const rect = editbar.getBoundingClientRect();
    editbarDrag = {
      id: event.pointerId,
      dx: event.clientX - rect.left,
      dy: event.clientY - rect.top
    };
    editbar.classList.add('is-dragging');
    editbar.setPointerCapture(event.pointerId);
    event.preventDefault();
  });

  editbar.addEventListener('pointermove', event => {
    if (!editbarDrag || event.pointerId !== editbarDrag.id) return;
    placeEditbar(event.clientX - editbarDrag.dx, event.clientY - editbarDrag.dy);
  });

  editbar.addEventListener('pointerup', endEditbarDrag);
  editbar.addEventListener('pointercancel', endEditbarDrag);

  window.addEventListener('resize', () => {
    if (editbar.hidden || !editbar.style.left) return;
    const rect = editbar.getBoundingClientRect();
    placeEditbar(rect.left, rect.top);
  });

  // ---------- presentation mode ----------
  let fallbackPresentation = false;

  function isFullscreen() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function syncPresentation() {
    const fullscreen = isFullscreen();
    if (fullscreen) fallbackPresentation = false;
    const presenting = fullscreen || fallbackPresentation;
    document.body.classList.toggle('review-presenting', presenting);
    exitPresentBtn.hidden = !fallbackPresentation;
    if (!presenting) showToolbar(true);
  }

  function exitPresentation() {
    fallbackPresentation = false;
    if (isFullscreen()) {
      if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    }
    syncPresentation();
  }

  async function enterPresentation() {
    hideExportMenu();
    if (editing) setEditing(false);
    closeSidebar();
    hidePopover();
    const el = document.documentElement;
    try {
      if (el.requestFullscreen) {
        await el.requestFullscreen();
      } else if (el.webkitRequestFullscreen) {
        el.webkitRequestFullscreen();
      } else {
        fallbackPresentation = true;
      }
    } catch (err) {
      // Some browsers or embedded previews block the Fullscreen API.
      fallbackPresentation = true;
    }
    syncPresentation();
  }

  exitPresentBtn.addEventListener('click', exitPresentation);
  document.addEventListener('fullscreenchange', syncPresentation);
  document.addEventListener('webkitfullscreenchange', syncPresentation);

  function hideExportMenu() {
    exportMenu.hidden = true;
  }

  function closeSidebar() {
    sidebar.classList.remove('is-open');
    annotateBtn.classList.remove('is-on');
  }

  function openSidebar() {
    renderSidebar();
    sidebar.classList.add('is-open');
    annotateBtn.classList.add('is-on');
  }

  function toggleSidebar() {
    if (sidebar.classList.contains('is-open')) closeSidebar();
    else openSidebar();
  }

  function isEditableBlock(el) {
    if (!el || el.closest('#review-layer-ui')) return false;
    if (el.closest('.chrome, .foot, #nav, #hint')) return false;
    if (SKIP_TAGS.has(el.tagName)) return false;
    if (!el.textContent || !el.textContent.trim()) return false;
    for (const child of el.children) {
      if (!INLINE_TAGS.has(child.tagName)) return false;
    }
    return true;
  }

  function scanEditable() {
    blockMap.clear();
    slides.forEach((slide, slideIndex) => {
      let blockIndex = 0;
      const nodes = [slide, ...slide.querySelectorAll('*')];
      nodes.forEach(el => {
        if (!(el instanceof Element)) return;
        if (el.closest('#review-layer-ui')) return;
        const existing = el.getAttribute('data-edit-id');
        if (existing) {
          blockMap.set(existing, el);
          const match = existing.match(/-b(\d+)$/);
          if (match) blockIndex = Math.max(blockIndex, Number(match[1]) + 1);
          return;
        }
        if (!isEditableBlock(el)) return;
        if (el.parentElement && el.parentElement.closest('[data-edit-id]')) return;
        const id = 's' + slideIndex + '-b' + blockIndex;
        blockIndex += 1;
        el.setAttribute('data-edit-id', id);
        blockMap.set(id, el);
      });
    });
  }

  function applyRecord(el, record) {
    if (!record) return;
    if (record.originalHtml && !el.dataset.originalHtml) {
      el.dataset.originalHtml = record.originalHtml;
    }
    if (record.originalText && !el.dataset.originalText) {
      el.dataset.originalText = record.originalText;
    }
    if (typeof record.html === 'string') el.innerHTML = record.html;
    if (record.sizeLevel && record.sizeLevel !== '1') {
      let span = el.querySelector(':scope > span.review-size');
      if (!span) {
        span = document.createElement('span');
        span.className = 'review-size';
        while (el.firstChild) span.appendChild(el.firstChild);
        el.appendChild(span);
      }
      span.style.fontSize = record.sizeLevel + 'em';
      el.dataset.sizeLevel = record.sizeLevel;
    }
    if (record.color) {
      el.style.color = record.color;
      el.dataset.editColor = record.color;
    }
    if (record.bold) {
      el.dataset.origWeight = record.origWeight || '';
      el.style.fontWeight = '700';
      el.dataset.editBold = '1';
    }
  }

  function applySavedEdits() {
    Object.entries(edits).forEach(([id, record]) => {
      const el = blockMap.get(id);
      if (el) applyRecord(el, record);
    });
  }

  function ensureOriginal(el) {
    if (!el.dataset.originalHtml) {
      el.dataset.originalHtml = el.innerHTML;
      el.dataset.originalText = el.textContent || '';
    }
  }

  function parseSlideFromId(id) {
    const match = String(id || '').match(/^s(\d+)-/);
    return match ? Number(match[1]) : -1;
  }

  function recordBlock(el) {
    const id = el.getAttribute('data-edit-id');
    if (!id) return;
    ensureOriginal(el);
    const slideIndex = parseSlideFromId(id);
    edits[id] = {
      id,
      slide: slideIndex,
      html: el.innerHTML,
      text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
      originalHtml: el.dataset.originalHtml || '',
      originalText: el.dataset.originalText || '',
      sizeLevel: el.dataset.sizeLevel || '1',
      color: el.dataset.editColor || '',
      bold: el.dataset.editBold === '1',
      origWeight: el.dataset.origWeight || '',
      ts: Date.now()
    };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveJSON(E_KEY, edits), 220);
  }

  function unwrapSize(el) {
    const span = el.querySelector(':scope > span.review-size');
    if (!span) return;
    while (span.firstChild) el.insertBefore(span.firstChild, span);
    span.remove();
  }

  function applySize(factor) {
    if (!selectedBlock) {
      toast('先点一段文字，再调字号');
      return;
    }
    ensureOriginal(selectedBlock);
    if (Number(factor) === 1) {
      unwrapSize(selectedBlock);
      delete selectedBlock.dataset.sizeLevel;
    } else {
      let span = selectedBlock.querySelector(':scope > span.review-size');
      if (!span) {
        span = document.createElement('span');
        span.className = 'review-size';
        while (selectedBlock.firstChild) span.appendChild(selectedBlock.firstChild);
        selectedBlock.appendChild(span);
      }
      span.style.fontSize = factor + 'em';
      selectedBlock.dataset.sizeLevel = String(factor);
    }
    recordBlock(selectedBlock);
    updateEditbar();
    toast('字号已调整');
  }

  function applyColor(color) {
    if (!selectedBlock) {
      toast('先点一段文字，再调颜色');
      return;
    }
    ensureOriginal(selectedBlock);
    selectedBlock.style.color = color;
    selectedBlock.dataset.editColor = color;
    recordBlock(selectedBlock);
    updateEditbar();
  }

  function toggleBold() {
    if (!selectedBlock) {
      toast('先点一段文字，再加粗');
      return;
    }
    ensureOriginal(selectedBlock);
    if (selectedBlock.dataset.editBold === '1') {
      const original = selectedBlock.dataset.origWeight || '';
      if (original) selectedBlock.style.fontWeight = original;
      else selectedBlock.style.removeProperty('font-weight');
      delete selectedBlock.dataset.editBold;
    } else {
      selectedBlock.dataset.origWeight = selectedBlock.style.fontWeight || '';
      selectedBlock.style.fontWeight = '700';
      selectedBlock.dataset.editBold = '1';
    }
    recordBlock(selectedBlock);
    updateEditbar();
  }

  function resetBlock() {
    if (!selectedBlock) return;
    const id = selectedBlock.getAttribute('data-edit-id');
    if (!id) return;
    ensureOriginal(selectedBlock);
    selectedBlock.innerHTML = selectedBlock.dataset.originalHtml || selectedBlock.innerHTML;
    selectedBlock.style.removeProperty('color');
    selectedBlock.style.removeProperty('font-weight');
    ['sizeLevel', 'editColor', 'editBold', 'origWeight', 'originalHtml', 'originalText']
      .forEach(key => delete selectedBlock.dataset[key]);
    delete edits[id];
    saveJSON(E_KEY, edits);
    updateEditbar();
    toast('已恢复这一块的原始样式');
  }

  function updateEditbar() {
    const size = selectedBlock ? (selectedBlock.dataset.sizeLevel || '1') : '1';
    sizeButtons.forEach(button => {
      button.classList.toggle('is-on', button.dataset.size === size);
    });
    const color = selectedBlock ? (selectedBlock.dataset.editColor || '') : '';
    swatches.forEach(button => {
      button.classList.toggle('is-on', color && button.dataset.color.toLowerCase() === color.toLowerCase());
    });
    boldBtn.classList.toggle('is-on', !!selectedBlock && selectedBlock.dataset.editBold === '1');
  }

  function selectBlock(el) {
    if (!el) return;
    if (selectedBlock && selectedBlock !== el) selectedBlock.classList.remove('review-selected');
    selectedBlock = el;
    ensureOriginal(el);
    el.classList.add('review-selected');
    updateEditbar();
  }

  function clearSelected() {
    if (selectedBlock) selectedBlock.classList.remove('review-selected');
    selectedBlock = null;
    updateEditbar();
  }

  function setEditing(on) {
    editing = !!on;
    document.body.classList.toggle('review-editing', editing);
    editbar.hidden = !editing;
    if (editing) requestAnimationFrame(restoreEditbarPosition);
    editBtn.classList.toggle('is-on', editing);
    scanEditable();

    if (editing) {
      document.querySelectorAll('[data-edit-id]').forEach(el => {
        ensureOriginal(el);
        el.setAttribute('contenteditable', 'true');
        el.setAttribute('spellcheck', 'false');
      });
      clearHighlights();
      hidePopover();
      closeSidebar();
      showToolbar(true);
      toast('编辑模式：点文字直接改；方向键不会翻页');
    } else {
      document.querySelectorAll('[data-edit-id]').forEach(el => {
        el.removeAttribute('contenteditable');
        el.classList.remove('review-selected');
      });
      selectedBlock = null;
      updateEditbar();
      renderHighlights();
      toast('已退出编辑，改动已保存');
    }
  }

  function textOffsets(slide, range) {
    try {
      const pre = document.createRange();
      pre.selectNodeContents(slide);
      pre.setEnd(range.startContainer, range.startOffset);
      const start = pre.toString().length;
      pre.setEnd(range.endContainer, range.endOffset);
      const end = pre.toString().length;
      return { start, end };
    } catch (err) {
      return null;
    }
  }

  function rangeFromOffsets(slide, start, end) {
    const walker = document.createTreeWalker(slide, NodeFilter.SHOW_TEXT);
    let pos = 0;
    let startNode = null;
    let endNode = null;
    let startOffset = 0;
    let endOffset = 0;
    let node;
    while ((node = walker.nextNode())) {
      const length = node.nodeValue.length;
      if (!startNode && start >= pos && start <= pos + length) {
        startNode = node;
        startOffset = start - pos;
      }
      if (!endNode && end >= pos && end <= pos + length) {
        endNode = node;
        endOffset = end - pos;
        break;
      }
      pos += length;
    }
    if (!startNode || !endNode) return null;
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return range;
  }

  function findAnnotationRange(annotation) {
    const slide = slides[annotation.slide];
    if (!slide || !annotation.quote) return null;
    const full = slide.textContent || '';
    let start = Number(annotation.start);
    if (!Number.isFinite(start) || full.slice(start, start + annotation.quote.length) !== annotation.quote) {
      start = full.indexOf(annotation.quote);
    }
    if (start < 0) return null;
    return rangeFromOffsets(slide, start, start + annotation.quote.length);
  }

  function clearHighlights() {
    if (window.CSS && CSS.highlights) CSS.highlights.delete('review-anno');
  }

  function renderHighlights() {
    if (!window.CSS || !CSS.highlights || typeof Highlight === 'undefined') return;
    CSS.highlights.delete('review-anno');
    const ranges = annotations
      .filter(annotation => annotation.type !== 'page')
      .map(findAnnotationRange)
      .filter(Boolean);
    if (ranges.length) CSS.highlights.set('review-anno', new Highlight(...ranges));
  }

  function showPopover(rect) {
    const width = Math.min(340, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
    let top = rect.bottom + 10;
    if (top + 180 > window.innerHeight) top = Math.max(12, rect.top - 190);
    popover.style.left = left + 'px';
    popover.style.top = top + 'px';
    popover.hidden = false;
    popText.value = '';
    popText.focus();
  }

  function hidePopover() {
    popover.hidden = true;
    pendingRange = null;
  }

  function openModal(title, placeholder, onSave, initialValue) {
    modalTitle.textContent = title;
    modalText.placeholder = placeholder;
    modalText.value = initialValue || '';
    modalSave = onSave;
    modal.hidden = false;
    modalText.focus();
  }

  function closeModal() {
    modal.hidden = true;
    modalSave = null;
  }

  function commitModal() {
    if (modal.hidden) return false;
    const value = modalText.value.trim();
    if (!value) {
      modalText.focus();
      return false;
    }
    const callback = modalSave;
    closeModal();
    if (callback) callback(value);
    return true;
  }

  function persistAll() {
    clearTimeout(saveTimer);
    saveJSON(E_KEY, edits);
    saveJSON(A_KEY, annotations);
  }

  function handleSaveShortcut() {
    if (!popover.hidden) {
      saveSelectionAnnotation();
      return;
    }
    if (!modal.hidden) {
      commitModal();
      return;
    }
    persistAll();
    toast('批注和改动已保存');
  }

  function saveSelectionAnnotation() {
    const comment = popText.value.trim();
    if (!comment) {
      toast('先写点批注内容');
      popText.focus();
      return;
    }
    if (!pendingRange) {
      hidePopover();
      return;
    }
    const slide = pendingRange.slide;
    const range = pendingRange.range;
    const offsets = textOffsets(slide, range);
    if (!offsets) {
      hidePopover();
      toast('这个选区跨了多个区域，换一段再试');
      return;
    }
    const slideIndex = slides.indexOf(slide);
    const full = slide.textContent || '';
    const quote = range.toString().replace(/\s+/g, ' ').trim();
    if (!quote) {
      hidePopover();
      return;
    }
    annotations.push({
      id: uid(),
      slide: slideIndex,
      title: slideTitle(slide),
      type: 'selection',
      quote,
      start: offsets.start,
      end: offsets.end,
      prefix: full.slice(Math.max(0, offsets.start - 30), offsets.start),
      suffix: full.slice(offsets.end, offsets.end + 30),
      comment,
      ts: Date.now()
    });
    saveJSON(A_KEY, annotations);
    hidePopover();
    window.getSelection()?.removeAllRanges();
    renderHighlights();
    renderSidebar();
    toast('批注已保存');
  }

  function savePageNote(slideIndex, comment) {
    annotations.push({
      id: uid(),
      slide: slideIndex,
      title: slideTitle(slides[slideIndex]),
      type: 'page',
      quote: '',
      comment,
      ts: Date.now()
    });
    saveJSON(A_KEY, annotations);
    renderSidebar();
    toast('整页批注已保存');
  }

  function renderSidebar() {
    if (!annoList) return;
    if (!annotations.length) {
      annoList.innerHTML = '<div class="review-anno-empty">还没有批注。划一段文字，或点上面的“整页批注”。</div>';
      return;
    }
    const sorted = [...annotations].sort((a, b) => (a.slide - b.slide) || (a.ts - b.ts));
    annoList.innerHTML = sorted.map(annotation => {
      const stale = annotation.type !== 'page' && !findAnnotationRange(annotation);
      const quote = annotation.type === 'page'
        ? '<div class="review-anno-quote is-page">整页批注</div>'
        : '<div class="review-anno-quote">“' + escapeHTML(annotation.quote) + '”' + (stale ? ' <span style="color:#b45309">（原文已修改）</span>' : '') + '</div>';
      return '<div class="review-anno-item">' +
        '<div class="review-anno-meta"><span>' + escapeHTML(pageLabel(annotation.slide)) + '</span><span>' + (annotation.type === 'page' ? 'PAGE' : 'TEXT') + '</span></div>' +
        quote +
        '<div class="review-anno-comment">' + escapeHTML(annotation.comment) + '</div>' +
        '<div class="review-anno-actions">' +
        '<button type="button" data-locate="' + annotation.id + '">定位</button>' +
        '<button type="button" data-edit="' + annotation.id + '">编辑</button>' +
        '<button type="button" data-delete="' + annotation.id + '">删除</button>' +
        '</div></div>';
    }).join('');
  }

  function locateAnnotation(id) {
    const annotation = annotations.find(item => item.id === id);
    if (!annotation) return;
    gotoSlide(annotation.slide);
    toast('已定位到第 ' + (annotation.slide + 1) + ' 页');
  }

  function editAnnotation(id) {
    const annotation = annotations.find(item => item.id === id);
    if (!annotation) return;
    openModal(
      '编辑批注 · 第 ' + (annotation.slide + 1) + ' 页',
      '修改这条批注',
      comment => {
        annotation.comment = comment;
        annotation.ts = Date.now();
        saveJSON(A_KEY, annotations);
        renderSidebar();
        toast('批注已更新');
      },
      annotation.comment
    );
  }

  function deleteAnnotation(id) {
    annotations = annotations.filter(item => item.id !== id);
    saveJSON(A_KEY, annotations);
    renderHighlights();
    renderSidebar();
    pushServerState({ skipMerge: true });
    toast('批注已删除');
  }

  function exportAnnotationsMarkdown() {
    if (!annotations.length) return '# 批注\n\n暂无批注。\n';
    const sorted = [...annotations].sort((a, b) => (a.slide - b.slide) || (a.ts - b.ts));
    let out = '# 批注\n\n';
    let current = -1;
    sorted.forEach(annotation => {
      if (annotation.slide !== current) {
        current = annotation.slide;
        out += '\n## ' + pageLabel(current) + '\n\n';
      }
      if (annotation.type === 'page') {
        out += '- **整页**：' + annotation.comment + '\n';
      } else {
        out += '- **“' + annotation.quote + '”**：' + annotation.comment + '\n';
      }
    });
    return out;
  }

  function exportChangesMarkdown() {
    const records = Object.values(edits).filter(record => record && record.id);
    if (!records.length) return '# 改动清单\n\n暂无改动。\n';
    const sorted = records.sort((a, b) => (a.slide - b.slide) || (a.ts - b.ts));
    let out = '# 改动清单\n\n';
    let current = -1;
    sorted.forEach(record => {
      const slide = slides[record.slide];
      if (!slide) return;
      if (record.slide !== current) {
        current = record.slide;
        out += '\n## ' + pageLabel(current) + '\n\n';
      }
      const original = (record.originalText || stripHTML(record.originalHtml) || '').replace(/\s+/g, ' ').trim();
      const currentText = stripHTML(record.html || '').replace(/\s+/g, ' ').trim();
      const styles = [];
      if (record.sizeLevel && record.sizeLevel !== '1') {
        const label = record.sizeLevel === '0.85' ? '小' : record.sizeLevel === '1.2' ? '大' : record.sizeLevel === '1.4' ? '特大' : record.sizeLevel;
        styles.push('字号 ' + label);
      }
      if (record.color) styles.push('颜色 ' + record.color);
      if (record.bold) styles.push('加粗');
      if (original === currentText && !styles.length) return;
      out += '### ' + (record.id || '文字块') + '\n\n';
      if (original !== currentText) {
        out += '- 原文：' + (original || '（空）') + '\n';
        out += '- 新文：' + (currentText || '（空）') + '\n';
      } else {
        out += '- 文字未改\n';
      }
      if (styles.length) out += '- 样式：' + styles.join('、') + '\n';
      out += '\n';
    });
    return out;
  }

  function blobToDataURL(blob) {
    return new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => resolve('');
      reader.readAsDataURL(blob);
    });
  }

  async function embedLocalImages(clone) {
    const images = [...clone.querySelectorAll('img[src^="images/"]')];
    await Promise.all(images.map(async img => {
      try {
        const response = await fetch(img.getAttribute('src'));
        const blob = await response.blob();
        const dataUrl = await blobToDataURL(blob);
        if (dataUrl) img.setAttribute('src', dataUrl);
      } catch (err) {
        // Keep the relative path if the fetch fails.
      }
    }));
  }

  async function cleanCloneForExport() {
    if (editing) setEditing(false);
    const clone = document.documentElement.cloneNode(true);
    await embedLocalImages(clone);
    clone.querySelectorAll('script[type="module"]').forEach(script => {
      script.textContent = script.textContent.replace(
        './assets/motion.min.js',
        'https://cdn.jsdelivr.net/npm/motion@11.11.17/+esm'
      );
    });
    clone.querySelectorAll('#review-layer-style, #review-layer-ui, #review-layer-script, #overview').forEach(node => node.remove());
    clone.querySelectorAll('[contenteditable]').forEach(node => node.removeAttribute('contenteditable'));
    [
      'data-edit-id', 'data-size-level', 'data-edit-color', 'data-edit-bold',
      'data-orig-weight', 'data-original-html', 'data-original-text', 'data-review-original-title'
    ].forEach(attr => {
      clone.querySelectorAll('[' + attr + ']').forEach(node => node.removeAttribute(attr));
    });
    clone.querySelectorAll('.review-selected, .review-size').forEach(node => {
      node.classList.remove('review-selected', 'review-size');
      if (!node.getAttribute('class')) node.removeAttribute('class');
    });
    clone.querySelectorAll('body').forEach(body => {
      body.classList.remove('review-editing');
    });
    clone.querySelectorAll('title').forEach(title => {
      title.textContent = title.textContent.replace(/（修改版）$/, '') + '（修改版）';
    });
    return '<!DOCTYPE html>\n' + clone.outerHTML;
  }

  function download(name, content, type) {
    const blob = new Blob([content], { type: type || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  }

  function stamp() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
  }

  async function exportHTML() {
    try {
      const html = await cleanCloneForExport();
      download('deck-edited-' + stamp() + '.html', html, 'text/html;charset=utf-8');
      toast('修改版 HTML 已导出');
    } catch (err) {
      toast('导出失败：' + (err && err.message ? err.message : '未知错误'));
    }
  }

  function exportChanges() {
    download('deck-changes-' + stamp() + '.md', exportChangesMarkdown(), 'text/markdown;charset=utf-8');
    toast('改动清单已导出');
  }

  function exportAnnotations() {
    download('deck-annotations-' + stamp() + '.md', exportAnnotationsMarkdown(), 'text/markdown;charset=utf-8');
    toast('批注已导出');
  }

  async function resetPage() {
    const index = currentIndex();
    if (!window.confirm('重置第 ' + (index + 1) + ' 页的改字和批注？')) return;
    [...Object.keys(edits)].forEach(id => {
      if (parseSlideFromId(id) !== index) return;
      const el = blockMap.get(id);
      const record = edits[id];
      if (el && record) {
        el.innerHTML = record.originalHtml || el.innerHTML;
        el.style.removeProperty('color');
        el.style.removeProperty('font-weight');
        ['sizeLevel', 'editColor', 'editBold', 'origWeight', 'originalHtml', 'originalText']
          .forEach(key => delete el.dataset[key]);
      }
      delete edits[id];
    });
    annotations = annotations.filter(annotation => annotation.slide !== index);
    try {
      if (STATE_ENDPOINT) {
        await fetch(STATE_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ annotations, edits, updatedAt: Date.now(), archive: true, clearedAt: serverClearedAt })
        });
      }
    } catch (err) {
      // Keep the local reset even if the archive service is unavailable.
    }
    try {
      localStorage.setItem(A_KEY, JSON.stringify(annotations));
      localStorage.setItem(E_KEY, JSON.stringify(edits));
    } catch (err) {}
    renderHighlights();
    renderSidebar();
    toast('已重置本页，原批注已归档');
  }

  async function resetAll() {
    if (!window.confirm('重置全部改字和批注？原批注会先归档。')) return;
    Object.keys(edits).forEach(id => {
      const el = blockMap.get(id);
      const record = edits[id];
      if (el && record) {
        el.innerHTML = record.originalHtml || el.innerHTML;
        el.style.removeProperty('color');
        el.style.removeProperty('font-weight');
        ['sizeLevel', 'editColor', 'editBold', 'origWeight', 'originalHtml', 'originalText']
          .forEach(key => delete el.dataset[key]);
      }
    });
    edits = {};
    annotations = [];
    const now = Date.now();
    serverClearedAt = now;
    try {
      if (STATE_ENDPOINT) {
        await fetch(STATE_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ annotations: [], edits: {}, updatedAt: now, clearedAt: now, clear: true })
        });
      }
    } catch (err) {
      // Keep the local reset even if the archive service is unavailable.
    }
    try {
      localStorage.setItem(A_KEY, '[]');
      localStorage.setItem(E_KEY, '{}');
    } catch (err) {}
    renderHighlights();
    renderSidebar();
    toast('已重置全部，原批注已归档');
  }

  function handleToolbarClick(event) {
    const button = event.target.closest('button');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'annotate') {
      if (editing) setEditing(false);
      toggleSidebar();
    }
    if (action === 'edit') setEditing(!editing);
    if (action === 'save') {
      persistAll();
      toast('批注和改动已保存');
      return;
    }
    if (action === 'export') {
      exportMenu.hidden = !exportMenu.hidden;
      return;
    }
    if (action === 'present') {
      enterPresentation();
      return;
    }
    if (action === 'done') setEditing(false);
    if (action === 'reset-block') resetBlock();
  }

  function handleExportClick(event) {
    const button = event.target.closest('[data-export]');
    if (!button) return;
    hideExportMenu();
    if (button.dataset.export === 'html') exportHTML();
    if (button.dataset.export === 'changes') exportChanges();
    if (button.dataset.export === 'annotations') exportAnnotations();
  }

  function handleEditbarClick(event) {
    const sizeButton = event.target.closest('[data-size]');
    if (sizeButton) {
      applySize(sizeButton.dataset.size);
      return;
    }
    const colorButton = event.target.closest('[data-color]');
    if (colorButton) {
      applyColor(colorButton.dataset.color);
      return;
    }
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.action === 'bold') toggleBold();
    if (button.dataset.action === 'reset-block') resetBlock();
    if (button.dataset.action === 'done') setEditing(false);
  }

  function handleSidebarClick(event) {
    const button = event.target.closest('button');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'close-sidebar') closeSidebar();
    if (action === 'page-note') {
      const index = currentIndex();
      openModal('整页批注 · 第 ' + (index + 1) + ' 页', '对这一页的整体意见', comment => savePageNote(index, comment));
    }
    if (action === 'export-annotations') exportAnnotations();
    if (action === 'reset-page') resetPage();
    if (action === 'reset-all') resetAll();
    if (button.dataset.locate) locateAnnotation(button.dataset.locate);
    if (button.dataset.edit) editAnnotation(button.dataset.edit);
    if (button.dataset.delete) deleteAnnotation(button.dataset.delete);
  }

  function handleDocumentSelection(event) {
    if (editing) return;
    if (event.target && event.target.closest && event.target.closest('#review-layer-ui')) return;
    setTimeout(() => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount) return;
      const range = selection.getRangeAt(0);
      const ancestor = range.commonAncestorContainer;
      const element = ancestor.nodeType === 1 ? ancestor : ancestor.parentElement;
      const slide = element ? element.closest('.slide') : null;
      if (!slide || !slides.includes(slide)) return;
      const text = selection.toString().replace(/\s+/g, ' ').trim();
      if (!text || text.length > 300) return;
      pendingRange = { slide, range: range.cloneRange() };
      showPopover(range.getBoundingClientRect());
    }, 10);
  }

  function handleKeydown(event) {
    if (event.key === 'Escape' && fallbackPresentation) {
      event.preventDefault();
      event.stopPropagation();
      exitPresentation();
      return;
    }

    if (event.key === 'Escape') {
      if (!modal.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeModal();
        return;
      }
      if (!popover.hidden) {
        event.preventDefault();
        event.stopPropagation();
        hidePopover();
        return;
      }
      if (sidebar.classList.contains('is-open')) {
        event.preventDefault();
        event.stopPropagation();
        closeSidebar();
        return;
      }
      if (editing) {
        event.preventDefault();
        event.stopPropagation();
        setEditing(false);
      }
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      handleSaveShortcut();
      return;
    }

    const target = event.target;
    const isTyping = target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

    if (editing && target && target.isContentEditable) {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Enter'].includes(event.key)) {
        event.stopPropagation();
      }
      return;
    }

    if (isTyping) {
      event.stopPropagation();
      return;
    }

    const insideUI = target && target.closest && target.closest('#review-layer-ui');
    if (insideUI) {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {
        event.stopPropagation();
      }
      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (event.key.toLowerCase() === 'e') {
      event.preventDefault();
      setEditing(!editing);
      return;
    }
    if (event.key.toLowerCase() === 'm') {
      event.preventDefault();
      toolbar.classList.toggle('is-visible');
    }
  }

  function handleFocusIn(event) {
    if (!editing) return;
    const block = event.target.closest && event.target.closest('[data-edit-id]');
    if (block) selectBlock(block);
  }

  function handleClick(event) {
    if (!editing) return;
    if (event.target.closest('#review-layer-ui')) return;
    const block = event.target.closest && event.target.closest('[data-edit-id]');
    if (block) selectBlock(block);
    else clearSelected();
  }

  function handleInput(event) {
    if (!editing) return;
    const block = event.target.closest && event.target.closest('[data-edit-id]');
    if (block) recordBlock(block);
  }

  function handlePaste(event) {
    if (!editing) return;
    const block = event.target.closest && event.target.closest('[data-edit-id]');
    if (!block) return;
    event.preventDefault();
    const text = (event.clipboardData || window.clipboardData).getData('text/plain');
    document.execCommand('insertText', false, text);
  }

  async function init() {
    slides = detectSlides();
    lastSlide = currentIndex();
    rememberSlideTitles();
    scanEditable();

    const serverState = await loadServerState();
    if (serverState) {
      serverClearedAt = Number(serverState.clearedAt) || 0;
      annotations = mergeAnnotations(annotations, serverState.annotations, serverClearedAt);
      edits = mergeEdits(edits, serverState.edits, serverClearedAt);
      try {
        localStorage.setItem(A_KEY, JSON.stringify(annotations));
        localStorage.setItem(E_KEY, JSON.stringify(edits));
      } catch (err) {
        // localStorage can be unavailable; server state still works.
      }
    }

    applySavedEdits();
    renderSidebar();
    renderHighlights();
    showToolbar();
    serverReady = true;
    scheduleServerSync();

    toolbar.addEventListener('click', handleToolbarClick);
    editbar.addEventListener('click', handleEditbarClick);
    exportMenu.addEventListener('click', handleExportClick);
    sidebar.addEventListener('click', handleSidebarClick);

    document.getElementById('review-popover').addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.dataset.action === 'cancel-anno') hidePopover();
      if (button.dataset.action === 'save-anno') saveSelectionAnnotation();
    });

    modal.addEventListener('click', event => {
      if (event.target === modal) {
        closeModal();
        return;
      }
      const button = event.target.closest('button');
      if (!button) return;
      if (button.dataset.action === 'cancel-modal') closeModal();
      if (button.dataset.action === 'save-modal') {
        commitModal();
      }
    });

    document.getElementById('review-custom-color').addEventListener('input', event => {
      applyColor(event.target.value);
    });

    document.addEventListener('mousedown', event => {
      if (!popover.hidden && !event.target.closest('#review-popover') && !event.target.closest('#review-layer-ui')) {
        hidePopover();
      }
    });
    popText.addEventListener('keydown', event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        event.stopPropagation();
        saveSelectionAnnotation();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        saveSelectionAnnotation();
      }
    });
    modalText.addEventListener('keydown', event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        event.stopPropagation();
        commitModal();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        commitModal();
      }
    });
    window.addEventListener('beforeunload', () => {
      clearTimeout(saveTimer);
      saveJSON(E_KEY, edits);
    });
    ['wheel', 'touchstart', 'touchmove', 'touchend'].forEach(type => {
      document.addEventListener(type, event => {
        if (event.target.closest && event.target.closest('#review-layer-ui')) {
          event.stopPropagation();
        }
      }, { capture: true, passive: true });
    });
    document.addEventListener('mouseup', handleDocumentSelection);
    window.addEventListener('keydown', handleKeydown, true);
    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('click', handleClick);
    document.addEventListener('input', handleInput);
    document.addEventListener('paste', handlePaste);

    document.addEventListener('click', event => {
      if (!event.target.closest('#review-export-wrap')) hideExportMenu();
    });

    document.addEventListener('mousemove', event => {
      if (event.clientY < 84) showToolbar();
    });

    toolbar.addEventListener('mouseenter', () => showToolbar(true));
    toolbar.addEventListener('mouseleave', () => showToolbar());

    setInterval(() => {
      const index = currentIndex();
      if (index !== lastSlide) {
        lastSlide = index;
        hidePopover();
        hideExportMenu();
      }
    }, 280);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 0), { once: true });
  } else {
    setTimeout(init, 0);
  }
})();
