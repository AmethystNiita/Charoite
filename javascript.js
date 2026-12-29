    const DB_NAME = "charoite-db";
    const DB_VERSION = 2;
    const STORE_NAME = "state";
    const DOC_STATE_KEY = "document";
    const UI_SETTINGS_KEY = "settings";
    const RECENT_KEY = "recent_docs";
    const MAX_HISTORY = 60;

    const audioById = new Map();
    const audioIdByData = new Map();
    function snapshotHtml(html) {
      if (!html.includes("src=\"data:audio/")) return html;
      return html.replace(/ src="(data:audio\/[^"]*)"/g, (_, data) => {
        let id = audioIdByData.get(data);
        if (id === undefined) {
          id = audioById.size + 1;
          audioById.set(id, data);
          audioIdByData.set(data, id);
        }
        return ` data-ref="${id}"`;
      });
    }
    function restoreHtml(html) {
      if (!html.includes("data-ref=")) return html;
      return html.replace(/<audio([^>]*?) data-ref="(\d+)"/g, (m, attrs, id) => {
        const data = audioById.get(Number(id));
        return data ? `<audio${attrs} src="${data}"` : m;
      });
    }
    function savableHistory(stack) {
      return stack.some(h => h.includes("data-ref=")) ? [] : stack.slice(-20);
    }

    const page = document.getElementById("page");
    const documentName = document.getElementById("documentName");

    const fileButton = document.getElementById("fileButton");
    const editButton = document.getElementById("editButton");
    const insertButton = document.getElementById("insertButton");
    const symbolsButton = document.getElementById("symbolsButton");

    const fileMenu = document.getElementById("fileMenu");
    const editMenu = document.getElementById("editMenu");
    const insertMenu = document.getElementById("insertMenu");
    const symbolsMenu = document.getElementById("symbolsMenu");

    const symbolBar = document.getElementById("symbolBar");
    const symbolTabs = document.getElementById("symbolTabs");
    const symbolStrip = document.getElementById("symbolStrip");

    const undoBtn = document.getElementById("undoBtn");
    const redoBtn = document.getElementById("redoBtn");
    const fontSizeInput = document.getElementById("fontSizeInput");

    const loadInput = document.getElementById("loadInput");
    const importInput = document.getElementById("importInput");
    const fontInput = document.getElementById("fontInput");
    const imageInput = document.getElementById("imageInput");

    let customFontName = null;
    let customFontData = null;
    let autoUnicodeEnabled = false;
    let symbolBarVisible = false;
    let activeSymbolCategory = "subSup";
    let customPresets = [];
    let lastAutoConversion = null;

    let encryptEnabled = false;
    let encryptVerifyPassword = false;
    let encryptPassword = "";
    let pendingDecryptData = null;

    let exportOptions = {
      theme: "dark",
      scale: 2,
      showPage: true,
      gifDither: true
    };

    let historyStack = [];
    let historyIndex = -1;
    let isRestoringHistory = false;
    let historyTimer = null;

    let editingLatexEl = null;
    let editingImageEl = null;
    let savedEditorRange = null;

    function saveEditorSelection() {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      if (page.contains(range.commonAncestorContainer)) {
        savedEditorRange = range.cloneRange();
      }
    }

    function restoreEditorSelection() {
      const wanted = savedEditorRange;
      page.focus();
      const sel = window.getSelection();
      if (!sel) return false;
      if (wanted && page.contains(wanted.commonAncestorContainer)) {
        sel.removeAllRanges();
        sel.addRange(wanted);
        savedEditorRange = wanted;
        return true;
      }
      if (sel.rangeCount && page.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        return true;
      }
      return false;
    }

    page.addEventListener("keyup", saveEditorSelection);
    page.addEventListener("mouseup", saveEditorSelection);
    page.addEventListener("focus", saveEditorSelection);
    document.addEventListener("selectionchange", () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      if (page.contains(sel.anchorNode) || page.contains(sel.focusNode)) {
        saveEditorSelection();
        updateFormattingUI();
      }
    });

    function showErrorPopup(title, message) {
      const titleEl = document.getElementById("errorModalTitle");
      const msgEl = document.getElementById("errorModalMessage");
      const modalEl = document.getElementById("errorModal");
      if (titleEl) titleEl.textContent = title;
      if (msgEl) msgEl.textContent = message;
      if (modalEl) modalEl.classList.add("show");
    }

    document.querySelectorAll("[data-close]").forEach(btn => {
      btn.addEventListener("click", () => {
        const target = document.getElementById(btn.dataset.close);
        if (target) target.classList.remove("show");
      });
    });

    let dbPromise = null;
    function openDb() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) return reject(new Error("IndexedDB unavailable"));
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = e => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => { dbPromise = null; reject(req.error); };
      });
      return dbPromise;
    }

    async function dbGet(key) {
      try {
        const db = await openDb();
        return await new Promise((res, rej) => {
          const r = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
      } catch { return undefined; }
    }

    async function dbSet(key, val) {
      try {
        const db = await openDb();
        await new Promise((res, rej) => {
          const r = db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).put(val, key);
          r.onsuccess = () => res();
          r.onerror = () => rej(r.error);
        });
      } catch {}
    }

    async function dbDelete(key) {
      try {
        const db = await openDb();
        await new Promise((res, rej) => {
          const r = db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).delete(key);
          r.onsuccess = () => res();
          r.onerror = () => rej(r.error);
        });
      } catch {}
    }

    function updateUndoRedoUI() {
      if (undoBtn) undoBtn.disabled = historyIndex <= 0;
      if (redoBtn) redoBtn.disabled = historyIndex >= historyStack.length - 1;
    }

    function pushHistory(immediate = false) {
      if (isRestoringHistory) return;
      const snap = snapshotHtml(page.innerHTML);
      if (immediate) {
        clearTimeout(historyTimer);
        if (historyStack[historyIndex] === snap) return;
        historyStack = historyStack.slice(0, historyIndex + 1);
        historyStack.push(snap);
        if (historyStack.length > MAX_HISTORY) historyStack.shift();
        historyIndex = historyStack.length - 1;
        updateUndoRedoUI();
        return;
      }
      clearTimeout(historyTimer);
      historyTimer = setTimeout(() => {
        if (historyStack[historyIndex] === snap) return;
        historyStack = historyStack.slice(0, historyIndex + 1);
        historyStack.push(page.innerHTML);
        if (historyStack.length > MAX_HISTORY) historyStack.shift();
        historyIndex = historyStack.length - 1;
        updateUndoRedoUI();
        saveState();
      }, 300);
    }

    function doUndo() {
      if (historyIndex <= 0) return;
      isRestoringHistory = true;
      historyIndex--;
      page.innerHTML = restoreHtml(historyStack[historyIndex]);
      isRestoringHistory = false;
      updateUndoRedoUI();
      updateTextDirection();
      rerenderAllLatex();
      saveState();
    }

    function doRedo() {
      if (historyIndex >= historyStack.length - 1) return;
      isRestoringHistory = true;
      historyIndex++;
      page.innerHTML = restoreHtml(historyStack[historyIndex]);
      isRestoringHistory = false;
      updateUndoRedoUI();
      updateTextDirection();
      rerenderAllLatex();
      saveState();
    }

    if (undoBtn) undoBtn.addEventListener("click", doUndo);
    if (redoBtn) redoBtn.addEventListener("click", doRedo);
    const undoMenuBtn = document.getElementById("undoMenuButton");
    const redoMenuBtn = document.getElementById("redoMenuButton");
    if (undoMenuBtn) undoMenuBtn.addEventListener("click", () => { doUndo(); closeMenus(); });
    if (redoMenuBtn) redoMenuBtn.addEventListener("click", () => { doRedo(); closeMenus(); });

    function closeMenus() {
      [fileMenu, editMenu, insertMenu, symbolsMenu].forEach(m => m && m.classList.remove("show"));
      [fileButton, editButton, insertButton, symbolsButton].forEach(b => b && b.classList.remove("active"));
    }

    function wireMenu(btn, menu) {
      if (!btn || !menu) return;
      btn.addEventListener("click", e => {
        e.stopPropagation();
        const open = menu.classList.contains("show");
        closeMenus();
        if (!open) { menu.classList.add("show"); btn.classList.add("active"); }
      });
      menu.addEventListener("click", e => e.stopPropagation());
    }
    wireMenu(fileButton, fileMenu);
    wireMenu(editButton, editMenu);
    wireMenu(insertButton, insertMenu);
    wireMenu(symbolsButton, symbolsMenu);
    if (insertButton) insertButton.addEventListener("mousedown", e => e.preventDefault());
    if (insertButton) insertButton.addEventListener("click", () => {
      saveEditorSelection();
    });
    document.addEventListener("click", closeMenus);

    async function waitForMathJaxReady(timeoutMs = 3500) {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (window.MathJax && typeof window.MathJax.tex2svg === "function") {
          if (window.MathJax.startup && window.MathJax.startup.promise) {
            try { await window.MathJax.startup.promise; } catch {}
          }
          return true;
        }
        await new Promise(r => setTimeout(r, 60));
      }
      return Boolean(window.MathJax && typeof window.MathJax.tex2svg === "function");
    }

    function normalizeLatexSvg(node, isBlock) {
      const svg = node.querySelector("svg");
      if (!svg) return;
      const wAttr = svg.getAttribute("width");
      const hAttr = svg.getAttribute("height");
      if (!svg.getAttribute("viewBox") && wAttr && hAttr) {
        const wNum = parseFloat(wAttr);
        const hNum = parseFloat(hAttr);
        if (Number.isFinite(wNum) && Number.isFinite(hNum) && wNum > 0 && hNum > 0) {
          svg.setAttribute("viewBox", `0 0 ${wNum} ${hNum}`);
        }
      }
    }

    function renderLatexInto(container, tex, isBlock) {
      if (!tex || !tex.trim()) { container.textContent = ""; return; }
      if (window.MathJax && typeof window.MathJax.tex2svg === "function") {
        try {
          const node = window.MathJax.tex2svg(tex, { display: Boolean(isBlock) });
          node.querySelectorAll("mjx-assistive-mml").forEach(m => m.remove());
          normalizeLatexSvg(node, isBlock);
          const hasError = Boolean(
            node.querySelector('g[data-mml-node="merror"], [data-mjx-error], mjx-merror, .mjx-error')
          );
          container.innerHTML = "";
          container.appendChild(node);
          if (hasError) {
            const errSpan = document.createElement("span");
            errSpan.textContent = tex;
            errSpan.style.cssText = "color:#ff5c6c;background:#17121f;padding:2px 6px;border-radius:4px;font-family:var(--mono-font);font-size:0.85em;margin-left:6px;";
            container.appendChild(errSpan);
          }
          return;
        } catch (err) {
          container.innerHTML = `<span style="color:#ff5c6c;background:#17121f;padding:2px 6px;border-radius:4px;font-family:var(--mono-font);font-size:0.88em;">${tex.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</span>`;
          return;
        }
      }
      container.textContent = tex;
    }

    function createLatexElement(tex, isBlock) {
      const el = document.createElement(isBlock ? "div" : "span");
      el.className = isBlock ? "latex-block" : "latex-inline";
      el.setAttribute("contenteditable", "false");
      el.setAttribute("data-latex", tex);
      renderLatexInto(el, tex, isBlock);
      return el;
    }

    function rerenderAllLatex() {
      page.querySelectorAll(".latex-inline, .latex-block").forEach(el => {
        const tex = el.getAttribute("data-latex") || "";
        const isBlock = el.classList.contains("latex-block");
        renderLatexInto(el, tex, isBlock);
      });
    }

    const SYMBOL_CATEGORIES = {
      subSup: [
        "₀", "₁", "₂", "₃", "₄", "₅", "₆", "₇", "₈", "₉", "₊", "₋", "₌", "₍", "₎", "ₙ", "ᵢ", "ₓ",
        "⁰", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹", "⁺", "⁻", "⁼", "⁽", "⁾", "ⁿ", "ⁱ", "ˣ"
      ],
      chem: [
        "→", "←", "⇌", "⇄", "↑", "↓", "∆", "°", "℃", "℉", "·", "⊕", "⊖", "≡",
        "H₂O", "CO₂", "O₂", "H₂", "N₂", "NH₃", "CH₄", "H₂SO₄", "HCl", "NaOH",
        "OH⁻", "H₃O⁺", "NH₄⁺", "SO₄²⁻", "NO₃⁻", "CO₃²⁻", "PO₄³⁻", "Fe²⁺", "Fe³⁺", "Cu²⁺"
      ],
      math: [
        "±", "∓", "×", "÷", "·", "√", "∛", "∜", "∞", "≈", "≠", "≤", "≥", "≡", "∝",
        "∑", "∏", "∫", "∬", "∮", "∂", "∇", "∠", "⊥", "∥", "°", "′", "″", "∴", "∵",
        "½", "⅓", "⅔", "¼", "¾", "⅛"
      ],
      greek: [
        "Α", "Β", "Γ", "Δ", "Ε", "Ζ", "Η", "Θ", "Ι", "Κ", "Λ", "Μ",
        "Ν", "Ξ", "Ο", "Π", "Ρ", "Σ", "Τ", "Υ", "Φ", "Χ", "Ψ", "Ω",
        "α", "β", "γ", "δ", "ε", "ζ", "η", "θ", "ι", "κ", "λ", "μ",
        "ν", "ξ", "ο", "π", "ρ", "ς", "σ", "τ", "υ", "φ", "χ", "ψ", "ω",
        "ϑ", "ϕ", "ϖ", "ϱ", "ϵ", "ϰ", "ϒ"
      ],
      sets: [
        "∈", "∉", "∋", "∌", "⊂", "⊆", "⊄", "⊃", "⊇", "∪", "∩", "∅",
        "∀", "∃", "∄", "¬", "∧", "∨", "⊕", "⇒", "⇔", "↦", "⊢", "⊨",
        "ℝ", "ℤ", "ℕ", "ℚ", "ℂ", "ℙ"
      ]
    };

    const SUBSCRIPT_MAP = {
      "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄",
      "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
      "+": "₊", "-": "₋", "=": "₌", "(": "₍", ")": "₎",
      "a": "ₐ", "e": "ₑ", "h": "ₕ", "i": "ᵢ", "j": "ⱼ",
      "k": "ₖ", "l": "ₗ", "m": "ₘ", "n": "ₙ", "o": "ₒ",
      "p": "ₚ", "r": "ᵣ", "s": "ₛ", "t": "ₜ", "u": "ᵤ",
      "v": "ᵥ", "x": "ₓ"
    };

    const SUPERSCRIPT_MAP = {
      "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴",
      "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
      "+": "⁺", "-": "⁻", "=": "⁼", "(": "⁽", ")": "⁾",
      "a": "ᵃ", "b": "ᵇ", "c": "ᶜ", "d": "ᵈ", "e": "ᵉ",
      "f": "ᶠ", "g": "ᵍ", "h": "ʰ", "i": "ⁱ", "j": "ʲ",
      "k": "ᵏ", "l": "ˡ", "m": "ᵐ", "n": "ⁿ", "o": "ᵒ",
      "p": "ᵖ", "r": "ʳ", "s": "ˢ", "t": "ᵗ", "u": "ᵘ",
      "v": "ᵛ", "w": "ʷ", "x": "ˣ", "y": "ʸ", "z": "ᶻ",
      "A": "ᴬ", "B": "ᴮ", "D": "ᴰ", "E": "ᴱ", "G": "ᴳ",
      "H": "ᴴ", "I": "ᴵ", "J": "ᴶ", "K": "ᴷ", "L": "ᴸ",
      "M": "ᴹ", "N": "ᴺ", "O": "ᴼ", "P": "ᴾ", "R": "ᴿ",
      "T": "ᵀ", "U": "ᵁ", "V": "ⱽ", "W": "ᵂ"
    };

    function convertStringWithMap(str, map) {
      let out = "";
      for (const ch of str) {
        if (!map[ch]) return null;
        out += map[ch];
      }
      return out;
    }

    function renderSymbolStrip(cat) {
      activeSymbolCategory = cat;
      symbolStrip.innerHTML = "";
      const items = cat === "custom" ? customPresets : (SYMBOL_CATEGORIES[cat] || []);
      for (const sym of items) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sym-btn";
        btn.textContent = sym;
        btn.title = "Insert " + sym;
        btn.addEventListener("mousedown", e => e.preventDefault());
        btn.addEventListener("click", () => {
          lastAutoConversion = null;
          insertTextAtCaret(sym);
          updateTextDirection();
          pushHistory(true);
          saveState();
        });
        symbolStrip.appendChild(btn);
      }
      symbolTabs.querySelectorAll(".symbol-tab").forEach(t => t.classList.toggle("active", t.dataset.cat === cat));
    }

    symbolTabs.addEventListener("click", e => {
      const tab = e.target.closest(".symbol-tab");
      if (!tab) return;
      renderSymbolStrip(tab.dataset.cat);
      saveUiSettings();
    });

    function insertTextAtCaret(text) {
      page.focus();
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) { page.appendChild(document.createTextNode(text)); return; }
      const range = sel.getRangeAt(0);
      if (!page.contains(range.commonAncestorContainer)) { page.appendChild(document.createTextNode(text)); return; }
      range.deleteContents();
      const node = document.createTextNode(text);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }

    const DIRECT_TRIGGERS = [
      ["<=>", "⇌"], ["<->", "⇌"], ["-->", "⟶"], ["<--", "⟵"],
      ["==>", "⟹"], ["<==", "⟸"], ["->", "→"], ["<-", "←"],
      ["=>", "⇒"], ["!=", "≠"], ["<=", "≤"], [">=", "≥"],
      ["~=", "≈"], ["+-", "±"], ["-+", "∓"], ["..", "·"],
      ["1/2", "½"], ["1/3", "⅓"], ["2/3", "⅔"], ["1/4", "¼"],
      ["3/4", "¾"], ["1/5", "⅕"], ["1/8", "⅛"]
    ];

    function replaceCharsBeforeCaret(charCount, replacement) {
      const selection = window.getSelection();
      if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
      const range = selection.getRangeAt(0);
      const container = range.startContainer;
      if (container.nodeType !== Node.TEXT_NODE) return false;
      const offset = range.startOffset;
      if (offset < charCount) return false;

      const text = container.nodeValue;
      const start = offset - charCount;
      const rawSlice = text.slice(start, offset);
      container.nodeValue = text.slice(0, start) + replacement + text.slice(offset);

      const newOffset = start + replacement.length;
      const newRange = document.createRange();
      newRange.setStart(container, newOffset);
      newRange.collapse(true);
      selection.removeAllRanges();
      selection.addRange(newRange);

      lastAutoConversion = {
        node: container,
        startOffset: start,
        endOffset: newOffset,
        raw: rawSlice,
        converted: replacement
      };
      return true;
    }

    function tryAutoConvertBeforeCaret() {
      if (!autoUnicodeEnabled) return false;
      const selection = window.getSelection();
      if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
      const range = selection.getRangeAt(0);
      const container = range.startContainer;
      if (container.nodeType !== Node.TEXT_NODE) return false;
      const offset = range.startOffset;
      const before = container.nodeValue.slice(0, offset);
      if (!before) return false;

      const groupSupMatch = before.match(/\^[\(\{]([^\)\}\n]+)[\)\}]$/);
      if (groupSupMatch) {
        const converted = convertStringWithMap(groupSupMatch[1], SUPERSCRIPT_MAP);
        if (converted) return replaceCharsBeforeCaret(groupSupMatch[0].length, converted);
      }

      const groupSubMatch = before.match(/_[\(\{]([^\)\}\n]+)[\)\}]$/);
      if (groupSubMatch) {
        const converted = convertStringWithMap(groupSubMatch[1], SUBSCRIPT_MAP);
        if (converted) return replaceCharsBeforeCaret(groupSubMatch[0].length, converted);
      }

      const ionMatch = before.match(/([A-Za-z₀-₉\)\]\}])\^([0-9]*[+-]|[+-])$/);
      if (ionMatch) {
        const converted = convertStringWithMap(ionMatch[2], SUPERSCRIPT_MAP);
        if (converted) return replaceCharsBeforeCaret(ionMatch[2].length + 1, converted);
      }

      const singleSupMatch = before.match(/\^([0-9a-zA-Z+-])$/);
      if (singleSupMatch) {
        const converted = SUPERSCRIPT_MAP[singleSupMatch[1]];
        if (converted) return replaceCharsBeforeCaret(2, converted);
      }

      const singleSubMatch = before.match(/_([0-9a-ehijklmnoprstuvx+-])$/);
      if (singleSubMatch) {
        const converted = SUBSCRIPT_MAP[singleSubMatch[1]];
        if (converted) return replaceCharsBeforeCaret(2, converted);
      }

      for (const [trigger, symbol] of DIRECT_TRIGGERS) {
        if (before.endsWith(trigger)) {
          if (trigger === "1/2" || trigger === "1/3" || trigger === "2/3" ||
              trigger === "1/4" || trigger === "3/4" || trigger === "1/5" || trigger === "1/8") {
            const charBeforeFraction = before[before.length - trigger.length - 1];
            if (charBeforeFraction && /[0-9A-Za-z₀-₉⁰-⁹]/.test(charBeforeFraction)) continue;
          }
          return replaceCharsBeforeCaret(trigger.length, symbol);
        }
      }

      const chemDigitMatch = before.match(/([A-Za-z\)\]\}])([0-9])$/);
      if (chemDigitMatch) {
        const prevChar = chemDigitMatch[1];
        const digit = chemDigitMatch[2];
        const prefixBeforePrev = before.slice(0, before.length - 2);
        const insideSupContext = /[\^⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]$/.test(prefixBeforePrev);
        const isMathExponentVar =
          /^[xyztnkij]$/i.test(prevChar) &&
          (prefixBeforePrev.length === 0 || /[\s+\-*/=(≤≥≠≈→⇌]/.test(prefixBeforePrev.slice(-1)));

        if (!insideSupContext && !isMathExponentVar) {
          const subDigit = SUBSCRIPT_MAP[digit];
          if (subDigit) return replaceCharsBeforeCaret(1, subDigit);
        }
      }

      const chemContMatch = before.match(/([₀-₉])([0-9])$/);
      if (chemContMatch) {
        const subDigit = SUBSCRIPT_MAP[chemContMatch[2]];
        if (subDigit) return replaceCharsBeforeCaret(1, subDigit);
      }

      const supContMatch = before.match(/([⁰¹²³⁴⁵⁶⁷⁸⁹])([+-])$/);
      if (supContMatch) {
        const supSign = SUPERSCRIPT_MAP[supContMatch[2]];
        if (supSign) return replaceCharsBeforeCaret(1, supSign);
      }

      return false;
    }

    document.getElementById("paletteToggleItem").addEventListener("click", () => {
      symbolBarVisible = !symbolBarVisible;
      symbolBar.classList.toggle("show", symbolBarVisible);
      document.getElementById("paletteToggleItem").classList.toggle("active-item", symbolBarVisible);
      saveUiSettings();
      closeMenus();
    });

    document.getElementById("autoTypeToggleItem").addEventListener("click", () => {
      autoUnicodeEnabled = !autoUnicodeEnabled;
      lastAutoConversion = null;
      document.getElementById("autoTypeToggleItem").classList.toggle("active-item", autoUnicodeEnabled);
      saveUiSettings();
      closeMenus();
    });

    const presetsModal = document.getElementById("presetsModal");
    const presetList = document.getElementById("presetList");
    const newPresetInput = document.getElementById("newPresetInput");

    function renderPresetList() {
      if (!presetList) return;
      presetList.innerHTML = "";
      customPresets.forEach((p, idx) => {
        const item = document.createElement("div");
        item.className = "list-item";
        const span = document.createElement("span");
        span.textContent = p;
        const del = document.createElement("button");
        del.className = "btn-danger";
        del.textContent = "remove";
        del.addEventListener("click", () => {
          customPresets.splice(idx, 1);
          renderPresetList();
          if (activeSymbolCategory === "custom") renderSymbolStrip("custom");
          saveState();
        });
        item.append(span, del);
        presetList.appendChild(item);
      });
    }

    const managePresetsBtn = document.getElementById("managePresetsButton");
    if (managePresetsBtn) {
      managePresetsBtn.addEventListener("click", () => {
        closeMenus();
        renderPresetList();
        if (presetsModal) presetsModal.classList.add("show");
        if (newPresetInput) newPresetInput.focus();
      });
    }
    const addPresetBtn = document.getElementById("addPresetBtn");
    if (addPresetBtn) {
      addPresetBtn.addEventListener("click", () => {
        const val = newPresetInput ? newPresetInput.value.trim() : "";
        if (!val) return;
        customPresets.push(val);
        newPresetInput.value = "";
        renderPresetList();
        if (activeSymbolCategory === "custom") renderSymbolStrip("custom");
        saveState();
      });
    }

    async function deriveAesKey(password, algo, usage) {
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password));
      return crypto.subtle.importKey("raw", hash, { name: algo }, false, usage);
    }

    async function encryptBytes(text, password, verify) {
      const data = new TextEncoder().encode(text);
      if (verify) {
        const key = await deriveAesKey(password, "AES-GCM", ["encrypt"]);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
        const magic = new TextEncoder().encode("CHG1");
        const out = new Uint8Array(4 + 12 + ct.byteLength);
        out.set(magic, 0);
        out.set(iv, 4);
        out.set(new Uint8Array(ct), 16);
        return out;
      } else {
        const key = await deriveAesKey(password, "AES-CTR", ["encrypt"]);
        const iv = crypto.getRandomValues(new Uint8Array(16));
        const ct = await crypto.subtle.encrypt({ name: "AES-CTR", counter: iv, length: 64 }, key, data);
        const out = new Uint8Array(16 + ct.byteLength);
        out.set(iv, 0);
        out.set(new Uint8Array(ct), 16);
        return out;
      }
    }

    function isGcmBytes(bytes) {
      return bytes.length > 16 && bytes[0] === 67 && bytes[1] === 72 && bytes[2] === 71 && bytes[3] === 49;
    }

    async function decryptBytes(bytes, password) {
      if (isGcmBytes(bytes)) {
        const key = await deriveAesKey(password, "AES-GCM", ["decrypt"]);
        const iv = bytes.slice(4, 16);
        const ct = bytes.slice(16);
        const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
        return new TextDecoder("utf-8").decode(pt);
      } else {
        const key = await deriveAesKey(password, "AES-CTR", ["decrypt"]);
        if (bytes.length < 16) return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        const iv = bytes.slice(0, 16);
        const ct = bytes.slice(16);
        const pt = await crypto.subtle.decrypt({ name: "AES-CTR", counter: iv, length: 64 }, key, ct);
        return new TextDecoder("utf-8", { fatal: false }).decode(pt);
      }
    }

    const encryptModal = document.getElementById("encryptModal");
    const encryptToggle = document.getElementById("encryptToggle");
    const verifyPasswordToggle = document.getElementById("verifyPasswordToggle");
    const encryptPasswordInput = document.getElementById("encryptPasswordInput");
    const toggleEncryptPwVis = document.getElementById("toggleEncryptPwVis");

    function updateEncryptUI() {
      const encBtn = document.getElementById("encryptButton");
      if (encBtn) encBtn.classList.toggle("active-item", encryptEnabled);
    }

    const encryptBtn = document.getElementById("encryptButton");
    if (encryptBtn) {
      encryptBtn.addEventListener("click", () => {
        closeMenus();
        if (encryptToggle) encryptToggle.checked = encryptEnabled;
        if (verifyPasswordToggle) verifyPasswordToggle.checked = encryptVerifyPassword;
        if (encryptPasswordInput) {
          encryptPasswordInput.value = encryptPassword;
          encryptPasswordInput.type = "password";
          encryptPasswordInput.disabled = !encryptEnabled;
        }
        if (toggleEncryptPwVis) toggleEncryptPwVis.textContent = "show";
        if (encryptModal) encryptModal.classList.add("show");
      });
    }

    if (encryptToggle) {
      encryptToggle.addEventListener("change", () => {
        if (encryptPasswordInput) {
          encryptPasswordInput.disabled = !encryptToggle.checked;
          if (encryptToggle.checked) encryptPasswordInput.focus();
        }
      });
    }

    if (toggleEncryptPwVis) {
      toggleEncryptPwVis.addEventListener("click", () => {
        if (!encryptPasswordInput) return;
        const hidden = encryptPasswordInput.type === "password";
        encryptPasswordInput.type = hidden ? "text" : "password";
        toggleEncryptPwVis.textContent = hidden ? "hide" : "show";
      });
    }

    const encryptCancelBtn = document.getElementById("encryptCancelButton");
    if (encryptCancelBtn) {
      encryptCancelBtn.addEventListener("click", () => encryptModal && encryptModal.classList.remove("show"));
    }
    const encryptSaveBtn = document.getElementById("encryptSaveButton");
    if (encryptSaveBtn) {
      encryptSaveBtn.addEventListener("click", () => {
        encryptEnabled = Boolean(encryptToggle && encryptToggle.checked);
        encryptVerifyPassword = Boolean(verifyPasswordToggle && verifyPasswordToggle.checked);
        encryptPassword = encryptPasswordInput ? encryptPasswordInput.value : "";
        updateEncryptUI();
        saveState();
        if (encryptModal) encryptModal.classList.remove("show");
      });
    }

    const decryptModal = document.getElementById("decryptModal");
    const decryptPasswordInput = document.getElementById("decryptPasswordInput");
    const toggleDecryptPwVis = document.getElementById("toggleDecryptPwVis");

    if (toggleDecryptPwVis) {
      toggleDecryptPwVis.addEventListener("click", () => {
        if (!decryptPasswordInput) return;
        const hidden = decryptPasswordInput.type === "password";
        decryptPasswordInput.type = hidden ? "text" : "password";
        toggleDecryptPwVis.textContent = hidden ? "hide" : "show";
      });
    }

    const decryptCancelBtn = document.getElementById("decryptCancelButton");
    if (decryptCancelBtn) {
      decryptCancelBtn.addEventListener("click", () => {
        if (decryptModal) decryptModal.classList.remove("show");
        pendingDecryptData = null;
      });
    }

    const decryptConfirmBtn = document.getElementById("decryptConfirmButton");
    if (decryptConfirmBtn) {
      decryptConfirmBtn.addEventListener("click", async () => {
        if (!pendingDecryptData) return;
        const { bytes, filename } = pendingDecryptData;
        const pw = decryptPasswordInput ? decryptPasswordInput.value : "";
        try {
          const decoded = await decryptBytes(bytes, pw);
          if (decryptModal) decryptModal.classList.remove("show");
          pendingDecryptData = null;
          loadCharoite(decoded, filename);
          // Opening an encrypted file turns encryption on, keeps the same password,
          // and matches verify mode to how the file was locked (GCM = verify, CTR = no verify)
          encryptEnabled = true;
          encryptPassword = pw;
          encryptVerifyPassword = isGcmBytes(bytes);
          updateEncryptUI();
          applyUiOptionStates();
          saveUiSettings();
          saveState();
        } catch {
          showErrorPopup("wrong password", "the password you entered is incorrect or the file is corrupted");
        }
      });
    }

    function escapeAttr(v) {
      return String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    }

    const toKebab = key => key.replace(/[A-Z]/g, c => "-" + c.toLowerCase());
    const toCamel = key => key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

    function formatSettings(sections) {
      const items = [];
      for (const [section, options] of Object.entries(sections)) {
        for (const [key, value] of Object.entries(options)) {
          if (value === undefined || value === null) continue;
          const text = typeof value === "boolean" ? (value ? "True" : "False")
            : typeof value === "number" ? String(value)
            : `"${escapeAttr(value)}"`;
          items.push(`{${section}.${toKebab(key)}=${text}}`);
        }
      }
      return `settings=[${items.join(",")}]`;
    }

    function parseSettings(body) {
      const sections = {};
      const re = /\{([a-z0-9-]+)\.([a-z0-9-]+)=(?:"((?:\\.|[^"\\])*)"|([^}"]*))\}/g;
      let match;
      while ((match = re.exec(body)) !== null) {
        const [, section, key, quoted, bare] = match;
        const value = quoted !== undefined ? quoted.replace(/\\(["\\])/g, "$1")
          : bare === "True" ? true
          : bare === "False" ? false
          : Number(bare);
        (sections[section] ||= {})[toCamel(key)] = value;
      }
      return sections;
    }

    function parseHeader(line) {
      const m = line.match(/^\s*\[(.*)\]\s*$/);
      if (!m) return null;
      const attrs = {};
      const re = /settings=\[((?:\{[a-z0-9.-]+=(?:"(?:\\.|[^"\\])*"|[^}"]*)\},?)*)\]|([A-Za-z0-9_-]+)\s*=\s*"((?:\\.|[^"])*)"/g;
      let match;
      while ((match = re.exec(m[1])) !== null) {
        if (match[1] !== undefined) attrs.settings = parseSettings(match[1]);
        else attrs[match[2]] = match[3].replace(/\\(["\\])/g, "$1");
      }
      return attrs;
    }

    function makeCharoiteFile() {
      const fontSize = parseInt(page.style.fontSize || "16", 10) || 16;
      const name = documentName.value.trim() || "untitled";
      const settings = formatSettings({
        editor: { autoUnicode: autoUnicodeEnabled },
        symbols: { barVisible: symbolBarVisible, activeCategory: activeSymbolCategory },
        encryption: { enabled: encryptEnabled, verifyPassword: encryptVerifyPassword },
        latex: { centered: Boolean(latexDisplayToggle && latexDisplayToggle.checked) },
        export: exportOptions
      });
      const presetsB64 = btoa(unescape(encodeURIComponent(JSON.stringify(customPresets))));
      const histB64 = btoa(unescape(encodeURIComponent(JSON.stringify({ stack: savableHistory(historyStack), index: Math.min(historyIndex, 19) }))));
      let header = `[file="charoite", version="4", name="${escapeAttr(name)}", font-size="${fontSize}", verify-pw="${encryptVerifyPassword ? "1" : "0"}", presets="${presetsB64}", history="${histB64}", ${settings}`;
      if (customFontData) {
        const fm = customFontData.match(/^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/);
        if (fm) header += `, font-mime="${escapeAttr(fm[1])}", font-base64="${fm[2]}"`;
      }
      header += "]";
      return header + "\n\n" + spoilersToPipes();
    }

    // In the .charoite body, spoilers look like ||text|| (like discord)
    function spoilersToPipes() {
      const copy = page.cloneNode(true);
      copy.querySelectorAll(".ch-spoiler").forEach(sp => {
        const kids = [...sp.childNodes];
        sp.replaceWith(document.createTextNode("||"), ...kids, document.createTextNode("||"));
      });
      return copy.innerHTML;
    }
    function pipesToSpoilers(html) {
      let open = false;
      return html.split(/(<[^>]*>)/).map(part => {
        if (part.startsWith("<") && part.endsWith(">")) return part;
        const bits = part.split("||");
        if (bits.length === 1) return part;
        let out = bits[0];
        for (let i = 1; i < bits.length; i++) {
          out += open ? "</span>" : '<span class="ch-spoiler">';
          open = !open;
          out += bits[i];
        }
        return out;
      }).join("");
    }

    function loadCharoite(text, fallbackName) {
      text = text.replace(/\r\n?/g, "\n");
      const nl = text.indexOf("\n");
      const attrs = nl !== -1 ? parseHeader(text.slice(0, nl)) : null;
      if (!attrs || attrs.file !== "charoite") {
        page.textContent = text;
        if (fallbackName) documentName.value = fallbackName.replace(/\.(txt|charoite)$/i, "");
        pushHistory(true);
        return;
      }
      documentName.value = attrs.name || (fallbackName ? fallbackName.replace(/\.(txt|charoite)$/i, "") : "untitled");
      if (attrs["font-size"]) {
        const sz = Math.max(6, Math.min(200, parseInt(attrs["font-size"], 10) || 16));
        page.style.fontSize = sz + "px";
        fontSizeInput.value = sz;
      }
      if (attrs["verify-pw"] !== undefined) encryptVerifyPassword = attrs["verify-pw"] === "1";
      let opts = null;
      if (attrs.settings) {
        const { editor = {}, symbols = {}, encryption = {}, latex = {}, export: exp } = attrs.settings;
        opts = {
          autoUnicodeEnabled: editor.autoUnicode,
          symbolBarVisible: symbols.barVisible,
          activeSymbolCategory: symbols.activeCategory,
          encryptEnabled: encryption.enabled,
          encryptVerifyPassword: encryption.verifyPassword,
          latexCentered: latex.centered,
          exportOptions: exp
        };
      } else if (attrs.options) {
        try { opts = JSON.parse(decodeURIComponent(escape(atob(attrs.options)))); } catch {}
      }
      if (opts && typeof opts === "object") {
        if (typeof opts.autoUnicodeEnabled === "boolean") autoUnicodeEnabled = opts.autoUnicodeEnabled;
        if (typeof opts.symbolBarVisible === "boolean") symbolBarVisible = opts.symbolBarVisible;
        if (opts.activeSymbolCategory) activeSymbolCategory = opts.activeSymbolCategory;
        if (typeof opts.encryptEnabled === "boolean") encryptEnabled = opts.encryptEnabled;
        if (typeof opts.encryptVerifyPassword === "boolean") encryptVerifyPassword = opts.encryptVerifyPassword;
        if (latexDisplayToggle && typeof opts.latexCentered === "boolean") {
          latexDisplayToggle.checked = opts.latexCentered;
        }
        if (opts.exportOptions && typeof opts.exportOptions === "object") {
          exportOptions = { ...exportOptions, ...opts.exportOptions };
        }
        applyUiOptionStates();
        saveUiSettings();
      }
      if (attrs.presets) {
        try {
          const parsed = JSON.parse(decodeURIComponent(escape(atob(attrs.presets))));
          if (Array.isArray(parsed)) customPresets = parsed;
        } catch {}
      }
      clearCustomFont();
      if (attrs["font-mime"] && attrs["font-base64"]) {
        installCustomFont("luni-custom-font", `data:${attrs["font-mime"]};base64,${attrs["font-base64"]}`);
      }
      let start = nl + 1;
      if (text.startsWith("\n", start)) start++;
      page.innerHTML = pipesToSpoilers(text.slice(start));
      if (attrs.history) {
        try {
          const h = JSON.parse(decodeURIComponent(escape(atob(attrs.history))));
          if (Array.isArray(h.stack) && h.stack.length) {
            historyStack = h.stack;
            historyIndex = Math.max(0, Math.min(h.index, h.stack.length - 1));
          } else { historyStack = [page.innerHTML]; historyIndex = 0; }
        } catch { historyStack = [page.innerHTML]; historyIndex = 0; }
      } else {
        historyStack = [page.innerHTML];
        historyIndex = 0;
      }
      updateEncryptUI();
      updateUndoRedoUI();
      updateTextDirection();
      rerenderAllLatex();
      renderSymbolStrip(activeSymbolCategory);
    }

    async function saveBlobFile(blob, filename, mime = "application/octet-stream", description = "File") {
      if (window.AndroidDownloadBridge) {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        window.AndroidDownloadBridge.saveFileFromDataUrl(dataUrl, filename);
        return true;
      }
      if (window.showSaveFilePicker) {
        try {
          const ext = "." + filename.split(".").pop();
          const handle = await window.showSaveFilePicker({
            suggestedName: filename,
            types: [{ description, accept: { [mime]: [ext] } }]
          });
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          return true;
        } catch (err) {
          if (err && err.name === "AbortError") return false;
        }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    }

    const confirmNewModal = document.getElementById("confirmNewModal");
    const confirmNewCancelBtn = document.getElementById("confirmNewCancelBtn");
    const confirmNewAcceptBtn = document.getElementById("confirmNewAcceptBtn");

    function applyUiOptionStates() {
      if (symbolBar) symbolBar.classList.toggle("show", symbolBarVisible);
      const paletteItem = document.getElementById("paletteToggleItem");
      const autoTypeItem = document.getElementById("autoTypeToggleItem");
      if (paletteItem) paletteItem.classList.toggle("active-item", symbolBarVisible);
      if (autoTypeItem) autoTypeItem.classList.toggle("active-item", autoUnicodeEnabled);
    }

    async function resetEverythingForNewDoc() {
      page.innerHTML = "";
      if (documentName) documentName.value = "untitled";
      page.style.fontSize = "16px";
      page.dir = "ltr";
      if (fontSizeInput) fontSizeInput.value = 16;

      encryptEnabled = false;
      encryptVerifyPassword = false;
      encryptPassword = "";
      pendingDecryptData = null;
      lastAutoConversion = null;
      customPresets = [];
      activeSymbolCategory = "subSup";
      symbolBarVisible = false;
      autoUnicodeEnabled = false;
      exportOptions = {
        theme: "dark",
        scale: 2,
        showPage: true,
        blendPages: false,
        gifDither: true
      };

      if (latexInput) latexInput.value = "";
      if (latexDisplayToggle) latexDisplayToggle.checked = false;
      if (latexPreview) latexPreview.innerHTML = "";

      clearCustomFont();

      historyStack = [""];
      historyIndex = 0;
      updateUndoRedoUI();
      updateEncryptUI();
      applyUiOptionStates();
      renderSymbolStrip(activeSymbolCategory);

      await dbDelete(DOC_STATE_KEY);
      await saveUiSettings();
      page.focus();
    }

    const newBtn = document.getElementById("newButton");
    if (newBtn) {
      newBtn.addEventListener("click", () => {
        closeMenus();
        if (confirmNewModal) confirmNewModal.classList.add("show");
      });
    }
    if (confirmNewCancelBtn) {
      confirmNewCancelBtn.addEventListener("click", () => {
        if (confirmNewModal) confirmNewModal.classList.remove("show");
      });
    }
    if (confirmNewAcceptBtn) {
      confirmNewAcceptBtn.addEventListener("click", async () => {
        if (confirmNewModal) confirmNewModal.classList.remove("show");
        await resetEverythingForNewDoc();
      });
    }

    const loadBtn = document.getElementById("loadButton");
    if (loadBtn) loadBtn.addEventListener("click", () => { loadInput && loadInput.click(); closeMenus(); });
    if (loadInput) {
      loadInput.addEventListener("change", e => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = ev => {
          const bytes = new Uint8Array(ev.target.result);
          const asText = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
          const firstLine = asText.split(/\r?\n/, 1)[0] || "";
          const attrs = parseHeader(firstLine);
          if (attrs && attrs.file === "charoite") {
            loadCharoite(asText, file.name);
            saveState();
          } else {
            pendingDecryptData = { bytes, filename: file.name };
            if (decryptPasswordInput) decryptPasswordInput.value = "";
            if (decryptModal) decryptModal.classList.add("show");
            setTimeout(() => decryptPasswordInput && decryptPasswordInput.focus(), 20);
          }
        };
        reader.readAsArrayBuffer(file);
        loadInput.value = "";
      });
    }

    const saveBtn = document.getElementById("saveButton");
    if (saveBtn) {
      saveBtn.addEventListener("click", async () => {
        closeMenus();
        const content = makeCharoiteFile();
        const base = ((documentName && documentName.value.trim()) || "untitled").replace(/[\\/:*?"<>|]/g, "_");
        let saved = false;
        if (encryptEnabled) {
          const enc = await encryptBytes(content, encryptPassword, encryptVerifyPassword);
          saved = await saveBlobFile(new Blob([enc], { type: "application/octet-stream" }), base + ".charoite", "application/x-charoite", "Encrypted Charoite file");
        } else {
          saved = await saveBlobFile(new Blob([content], { type: "text/plain;charset=utf-8" }), base + ".charoite", "application/x-charoite", "Charoite file");
        }
        if (saved) saveState();
      });
    }

    // --- File -> Info ---
    const infoModal = document.getElementById("infoModal");
    const infoGrid = document.getElementById("infoGrid");
    const infoModalTitle = document.getElementById("infoModalTitle");

    function openInfo(tab) {
      closeMenus();
      infoGrid.innerHTML = "";
      const text = page.innerText || "";
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      const chars = text.length;
      const charsNoSpace = text.replace(/\s+/g, "").length;
      const lines = text.split(/\r?\n/).length;
      const readMins = Math.max(1, Math.ceil(words / 200));

      const rows = tab === "general" ? [
        ["document name", documentName.value || "untitled"],
        ["words", words],
        ["characters", chars],
        ["characters not counting spaces", charsNoSpace],
        ["lines / paragraphs", lines],
        ["estimated reading time", `~${readMins} min`]
      ] : [
        ["format", ".charoite"],
        ["encryption", encryptEnabled ? (encryptVerifyPassword ? "AES-GCM" : "AES-CTR") : "none"],
        ["LaTeX blocks", page.querySelectorAll(".latex-inline, .latex-block").length],
        ["images", page.querySelectorAll("img").length],
        ["custom font", customFontData ? "embedded" : "default"],
        ["custom symbol presets", customPresets.length],
        ["undo history depth", `${historyIndex + 1} / ${historyStack.length}`],
        ["approximate size", `${Math.ceil(new Blob([page.innerHTML]).size / 1024 * 10) / 10} KB`]
      ];

      infoModalTitle.textContent = tab === "general" ? "info - general" : "info - others";
      for (const [label, val] of rows) {
        const l = document.createElement("div"); l.className = "info-label"; l.textContent = label;
        const v = document.createElement("div"); v.className = "info-val"; v.textContent = val;
        infoGrid.append(l, v);
      }
      infoModal.classList.add("show");
    }
    const infoGenBtn = document.getElementById("infoGeneralButton");
    const infoOthBtn = document.getElementById("infoOthersButton");
    if (infoGenBtn) infoGenBtn.addEventListener("click", () => openInfo("general"));
    if (infoOthBtn) infoOthBtn.addEventListener("click", () => openInfo("others"));

    // --- File -> Recent Documents ---
    const recentModal = document.getElementById("recentModal");
    const recentList = document.getElementById("recentList");

    async function renderRecent() {
      const list = (await dbGet(RECENT_KEY)) || [];
      recentList.innerHTML = "";
      if (!list.length) return;
      list.forEach((doc, idx) => {
        const item = document.createElement("div");
        item.className = "list-item";
        const meta = document.createElement("div");
        meta.className = "list-item-meta";
        meta.innerHTML = `<div class="list-item-title">${doc.name}</div><div class="list-item-sub">${new Date(doc.savedAt).toLocaleString()}</div>`;
        const actions = document.createElement("div");
        actions.className = "row";
        const openBtn = document.createElement("button");
        openBtn.className = "btn-ghost"; openBtn.textContent = "open";
        openBtn.addEventListener("click", () => {
          loadCharoite(doc.payload, doc.name + ".charoite");
          saveState();
          recentModal.classList.remove("show");
        });
        const delBtn = document.createElement("button");
        delBtn.className = "btn-danger"; delBtn.textContent = "×";
        delBtn.addEventListener("click", async () => {
          list.splice(idx, 1);
          await dbSet(RECENT_KEY, list);
          renderRecent();
        });
        actions.append(openBtn, delBtn);
        item.append(meta, actions);
        recentList.appendChild(item);
      });
    }
    const recentBtn = document.getElementById("recentButton");
    if (recentBtn) recentBtn.addEventListener("click", () => { closeMenus(); renderRecent(); recentModal && recentModal.classList.add("show"); });
    const saveSnapBtn = document.getElementById("saveSnapshotBtn");
    if (saveSnapBtn) {
      saveSnapBtn.addEventListener("click", async () => {
        const list = (await dbGet(RECENT_KEY)) || [];
        list.unshift({ name: (documentName && documentName.value.trim()) || "untitled", savedAt: Date.now(), payload: makeCharoiteFile() });
        await dbSet(RECENT_KEY, list.slice(0, 20));
        renderRecent();
      });
    }

    // --- Find & Replace ---
    const findModal = document.getElementById("findModal");
    const findInput = document.getElementById("findInput");
    const replaceInput = document.getElementById("replaceInput");
    const findCase = document.getElementById("findCase");
    const findRegex = document.getElementById("findRegex");
    const findStatus = document.getElementById("findStatus");

    function buildFindRegex() {
      const q = findInput ? findInput.value : "";
      if (!q) return null;
      const flags = "g" + (findCase && findCase.checked ? "" : "i");
      const pattern = findRegex && findRegex.checked ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(pattern, flags);
    }

    const findBtn = document.getElementById("findButton");
    if (findBtn) {
      findBtn.addEventListener("click", () => {
        closeMenus();
        if (findStatus) findStatus.textContent = "";
        if (findModal) findModal.classList.add("show");
        if (findInput) findInput.focus();
      });
    }
    const replaceAllBtn = document.getElementById("replaceAllBtn");
    if (replaceAllBtn) {
      replaceAllBtn.addEventListener("click", () => {
        try {
          const re = buildFindRegex();
          if (!re) return;
          let count = 0;
          const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
          const nodes = [];
          while (walker.nextNode()) nodes.push(walker.currentNode);
          for (const n of nodes) {
            if (n.parentElement && n.parentElement.closest(".latex-inline, .latex-block")) continue;
            const next = n.nodeValue.replace(re, () => { count++; return replaceInput ? replaceInput.value : ""; });
            if (next !== n.nodeValue) n.nodeValue = next;
          }
          if (findStatus) findStatus.textContent = `Replaced ${count} occurrence(s).`;
          pushHistory(true);
          saveState();
        } catch (e) { if (findStatus) findStatus.textContent = "Invalid regex: " + e.message; }
      });
    }

    // --- Formatting & Insert (with toggle off + active-state sync) ---
    const boldButton = document.getElementById("boldButton");
    const italicButton = document.getElementById("italicButton");
    const underlineButton = document.getElementById("underlineButton");
    const strikeButton = document.getElementById("strikeButton");
    const codeButton = document.getElementById("codeButton");
    const h1Button = document.getElementById("h1Button");
    const h2Button = document.getElementById("h2Button");
    const quoteButton = document.getElementById("quoteButton");
    const ulButton = document.getElementById("ulButton");

    function getSelectionElement() {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return null;
      const node = sel.anchorNode;
      if (!node) return null;
      const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      return el && page.contains(el) ? el : null;
    }

    function getActiveBlockTag() {
      const raw = (document.queryCommandValue("formatBlock") || "").replace(/[<>]/g, "").toLowerCase();
      if (raw === "h1" || raw === "h2" || raw === "blockquote") return raw;
      const el = getSelectionElement();
      if (!el) return "";
      const block = el.closest("h1, h2, blockquote");
      return block && page.contains(block) ? block.tagName.toLowerCase() : "";
    }

    function isInsideInlineCode() {
      const el = getSelectionElement();
      if (!el) return null;
      const codeEl = el.closest("code");
      return codeEl && page.contains(codeEl) ? codeEl : null;
    }

    function updateFormattingUI() {
      if (boldButton) boldButton.classList.toggle("active-item", document.queryCommandState("bold"));
      if (italicButton) italicButton.classList.toggle("active-item", document.queryCommandState("italic"));
      const spoilerBtn = document.getElementById("spoilerButton");
      if (spoilerBtn) spoilerBtn.classList.toggle("active-item", Boolean(getSelection().anchorNode && (getSelection().anchorNode.nodeType === 1 ? getSelection().anchorNode : getSelection().anchorNode.parentElement)?.closest(".ch-spoiler")));
      if (underlineButton) underlineButton.classList.toggle("active-item", document.queryCommandState("underline"));
      if (strikeButton) strikeButton.classList.toggle("active-item", document.queryCommandState("strikeThrough"));
      if (codeButton) codeButton.classList.toggle("active-item", Boolean(isInsideInlineCode()));
      const activeBlock = getActiveBlockTag();
      if (h1Button) h1Button.classList.toggle("active-item", activeBlock === "h1");
      if (h2Button) h2Button.classList.toggle("active-item", activeBlock === "h2");
      if (quoteButton) quoteButton.classList.toggle("active-item", activeBlock === "blockquote");
      if (ulButton) ulButton.classList.toggle("active-item", document.queryCommandState("insertUnorderedList"));
    }

    document.addEventListener("selectionchange", () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      if (page.contains(sel.anchorNode) || page.contains(sel.focusNode)) {
        updateFormattingUI();
      }
    });

    [boldButton, italicButton, underlineButton, strikeButton, codeButton, h1Button, h2Button, quoteButton, ulButton].forEach(btn => {
      if (btn) btn.addEventListener("mousedown", e => e.preventDefault());
    });

    function execFmt(cmd, val = null) {
      page.focus();
      document.execCommand(cmd, false, val);
      updateFormattingUI();
      pushHistory(true);
      saveState();
    }

    function toggleBlockFormat(tagName) {
      const activeBlock = getActiveBlockTag();
      if (activeBlock === tagName) {
        execFmt("formatBlock", "<div>");
      } else {
        execFmt("formatBlock", `<${tagName}>`);
      }
    }

    function toggleInlineCode() {
      page.focus();
      const sel = window.getSelection();
      const codeEl = isInsideInlineCode();
      if (codeEl) {
        const textNode = document.createTextNode(codeEl.textContent || "");
        codeEl.replaceWith(textNode);
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(textNode);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        updateFormattingUI();
        pushHistory(true);
        saveState();
        return;
      }
      const txt = sel && sel.toString() ? sel.toString() : "code";
      const safe = txt.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      execFmt("insertHTML", `<code>${safe}</code>`);
    }

    // Spoiler: wrap the selection (or unwrap the spoiler you're in). Works with bold, italic, headings, etc.
    function toggleSpoiler() {
      page.focus();
      const sel = window.getSelection();
      if (!sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      const spoilerOf = n => (n.nodeType === 1 ? n : n.parentElement)?.closest(".ch-spoiler");
      const existing = spoilerOf(range.startContainer);
      if (existing && page.contains(existing) && (range.collapsed || spoilerOf(range.endContainer) === existing)) {
        existing.replaceWith(...existing.childNodes);
        updateFormattingUI();
        pushHistory(true);
        saveState();
        return;
      }
      const span = document.createElement("span");
      span.className = "ch-spoiler";
      if (range.collapsed) {
        const zw = document.createTextNode("\u200B");
        span.appendChild(zw);
        range.insertNode(span);
        const caret = document.createRange();
        caret.setStart(zw, 1);
        caret.collapse(true);
        sel.removeAllRanges();
        sel.addRange(caret);
      } else {
        span.appendChild(range.extractContents());
        range.insertNode(span);
        const after = document.createRange();
        after.selectNodeContents(span);
        sel.removeAllRanges();
        sel.addRange(after);
      }
      updateFormattingUI();
      pushHistory(true);
      saveState();
    }
    const spoilerButton = document.getElementById("spoilerButton");
    if (spoilerButton) {
      spoilerButton.addEventListener("mousedown", e => e.preventDefault());
      spoilerButton.addEventListener("click", () => { toggleSpoiler(); closeMenus(); });
    }
    // Copy and paste buttons. Android uses the app's own clipboard bridge,
    // browsers use the normal clipboard API.
    const copyBtn = document.getElementById("copyButton");
    const pasteBtn = document.getElementById("pasteButton");
    [copyBtn, pasteBtn].forEach(b => b && b.addEventListener("mousedown", e => e.preventDefault()));
    function copySelection() {
      // Nothing selected: copy the whole page
      const selected = window.getSelection().toString();
      const text = selected || page.innerText.replace(/\n+$/, "");
      if (!text.trim()) { showErrorPopup("copy", "the page is empty right now, so there's nothing to copy"); return; }
      const bridge = window.AndroidDownloadBridge;
      if (bridge && bridge.setClipboardText) { bridge.setClipboardText(text); return; }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(() => document.execCommand("copy"));
      } else {
        document.execCommand("copy");
      }
    }
    async function pasteFromClipboard() {
      page.focus();
      restoreEditorSelection();
      const bridge = window.AndroidDownloadBridge;
      let text = null;
      if (bridge && bridge.getClipboardText) {
        text = bridge.getClipboardText();
      } else if (navigator.clipboard && navigator.clipboard.readText) {
        try { text = await navigator.clipboard.readText(); } catch {}
      }
      if (text === null) {
        showErrorPopup("paste", "your browser or client blocked the paste button, press ctrl+v, long tap and paste, or right click and paste instead");
        return;
      }
      if (!text) return;
      document.execCommand("insertText", false, text);
      updateFormattingUI();
      pushHistory(true);
      saveState();
    }
    if (copyBtn) copyBtn.addEventListener("click", () => { copySelection(); closeMenus(); });
    if (pasteBtn) pasteBtn.addEventListener("click", () => { pasteFromClipboard(); closeMenus(); });

    // Android app: a soft click sound on every button tap (handled natively)
    document.addEventListener("click", e => {
      const btn = e.target.closest && e.target.closest("button");
      if (!btn || btn.disabled) return;
      const bridge = window.AndroidDownloadBridge;
      if (bridge && bridge.playClick) bridge.playClick();
    }, true);

    // Click a spoiler to peek (only when nothing is selected, so editing still works)
    page.addEventListener("click", e => {
      const sp = e.target.closest && e.target.closest(".ch-spoiler");
      if (sp && window.getSelection().isCollapsed) sp.classList.toggle("revealed");
    });

    if (boldButton) boldButton.addEventListener("click", () => { execFmt("bold"); closeMenus(); });
    if (italicButton) italicButton.addEventListener("click", () => { execFmt("italic"); closeMenus(); });
    if (underlineButton) underlineButton.addEventListener("click", () => { execFmt("underline"); closeMenus(); });
    if (strikeButton) strikeButton.addEventListener("click", () => { execFmt("strikeThrough"); closeMenus(); });
    if (codeButton) codeButton.addEventListener("click", () => { toggleInlineCode(); closeMenus(); });
    if (h1Button) h1Button.addEventListener("click", () => { toggleBlockFormat("h1"); closeMenus(); });
    if (h2Button) h2Button.addEventListener("click", () => { toggleBlockFormat("h2"); closeMenus(); });
    if (quoteButton) quoteButton.addEventListener("click", () => { toggleBlockFormat("blockquote"); closeMenus(); });
    if (ulButton) ulButton.addEventListener("click", () => { execFmt("insertUnorderedList"); closeMenus(); });

    // Android app: dim the system bars while any popup is open.
    if (window.AndroidDownloadBridge && window.AndroidDownloadBridge.setBarsDimmed) {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      const syncBars = () => window.AndroidDownloadBridge.setBarsDimmed(
        Boolean(document.querySelector(".modal-backdrop.show"))
      );
      const barObserver = new MutationObserver(syncBars);
      backdrops.forEach(el => barObserver.observe(el, { attributes: true, attributeFilter: ["class"] }));
      syncBars();
    }

    // Font size
    if (fontSizeInput) {
      const applyFontSize = size => {
        page.style.fontSize = size + "px";
        saveState();
      };
      fontSizeInput.addEventListener("input", () => {
        const size = parseInt(fontSizeInput.value, 10);
        if (size >= 6 && size <= 200) applyFontSize(size);
      });
      fontSizeInput.addEventListener("change", () => {
        const size = Math.min(200, Math.max(6, parseInt(fontSizeInput.value, 10) || 16));
        fontSizeInput.value = size;
        applyFontSize(size);
      });
    }

    // Custom font
    function updateFontButton() {
      const button = document.getElementById("fontButton");
      if (button) button.textContent = customFontData ? "clear font" : "load font";
    }

    function clearCustomFont() {
      customFontName = null;
      customFontData = null;
      document.getElementById("custom-font-style")?.remove();
      page.style.fontFamily = "";
      updateFontButton();
    }

    function installCustomFont(name, dataUrl) {
      customFontName = name;
      customFontData = dataUrl;
      let style = document.getElementById("custom-font-style");
      if (!style) {
        style = document.createElement("style");
        style.id = "custom-font-style";
        document.head.appendChild(style);
      }
      style.textContent = `@font-face { font-family: "luni-custom-font"; src: url("${dataUrl}"); }`;
      page.style.fontFamily = '"luni-custom-font", sans-serif';
      updateFontButton();
    }

    // Import a .txt file at the end of the document
    const importButton = document.getElementById("importButton");
    if (importButton && importInput) {
      importButton.addEventListener("click", () => {
        closeMenus();
        importInput.click();
      });
      importInput.addEventListener("change", () => {
        const file = importInput.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          const lines = reader.result.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
          const isEmpty = !page.textContent.trim() && !page.querySelector("img, .latex-inline, .latex-block");
          if (isEmpty) page.innerHTML = "";
          lines.forEach(text => {
            const line = document.createElement("div");
            if (text) line.textContent = text;
            else line.appendChild(document.createElement("br"));
            page.appendChild(line);
          });
          updateTextDirection();
          pushHistory(true);
          saveState();
        };
        reader.onerror = () => showErrorPopup("import failed", "Could not read that file.");
        reader.readAsText(file);
        importInput.value = "";
      });
    }

    const fontButton = document.getElementById("fontButton");
    if (fontButton && fontInput) {
      // Android's file picker can grey out fonts when filtered by extension.
      if (window.AndroidDownloadBridge) fontInput.removeAttribute("accept");
      fontButton.addEventListener("click", () => {
        closeMenus();
        if (customFontData) {
          clearCustomFont();
          saveState();
        } else {
          fontInput.click();
        }
      });
      fontInput.addEventListener("change", () => {
        const file = fontInput.files[0];
        if (!file) return;
        const match = file.name.toLowerCase().match(/\.(ttf|otf|woff2?)$/);
        if (!match) {
          showErrorPopup("not a font", "Please choose a .ttf, .otf, .woff or .woff2 file.");
          fontInput.value = "";
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const base64 = reader.result.slice(reader.result.indexOf(",") + 1);
          installCustomFont("luni-custom-font", `data:font/${match[1]};base64,${base64}`);
          saveState();
        };
        reader.readAsDataURL(file);
        fontInput.value = "";
      });
    }

    // LaTeX Modal
    const latexModal = document.getElementById("latexModal");
    const latexInput = document.getElementById("latexInput");
    const latexDisplayToggle = document.getElementById("latexDisplayToggle");
    const latexPreview = document.getElementById("latexPreview");

    if (latexInput) {
      latexInput.addEventListener("input", () => {
        if (latexPreview) renderLatexInto(latexPreview, latexInput.value, Boolean(latexDisplayToggle && latexDisplayToggle.checked));
      });
    }
    if (latexDisplayToggle) {
      latexDisplayToggle.addEventListener("change", () => {
        if (latexPreview && latexInput) renderLatexInto(latexPreview, latexInput.value, latexDisplayToggle.checked);
      });
    }
    const insertLatexBtn = document.getElementById("insertLatexButton");
    if (insertLatexBtn) {
      insertLatexBtn.addEventListener("mousedown", e => e.preventDefault());
      insertLatexBtn.addEventListener("click", () => {
        saveEditorSelection();
        closeMenus();
        editingLatexEl = null;
        if (latexInput) latexInput.value = "";
        if (latexDisplayToggle) latexDisplayToggle.checked = false;
        if (latexPreview) latexPreview.innerHTML = "";
        if (latexModal) latexModal.classList.add("show");
        if (latexInput) latexInput.focus();
      });
    }
    const latexCancelBtn = document.getElementById("latexCancelBtn");
    if (latexCancelBtn) latexCancelBtn.addEventListener("click", () => latexModal && latexModal.classList.remove("show"));
    const latexInsertBtn = document.getElementById("latexInsertBtn");
    if (latexInsertBtn) {
      latexInsertBtn.addEventListener("click", () => {
        const tex = latexInput ? latexInput.value.trim() : "";
        if (!tex) return;
        const isBlock = Boolean(latexDisplayToggle && latexDisplayToggle.checked);
        if (editingLatexEl) {
          const replacement = createLatexElement(tex, isBlock);
          editingLatexEl.replaceWith(replacement);
          editingLatexEl = null;
        } else {
          const el = createLatexElement(tex, isBlock);
          const space = document.createTextNode(" ");

          if (restoreEditorSelection()) {
            const range = window.getSelection().getRangeAt(0);
            range.deleteContents();
            range.insertNode(space);
            range.insertNode(el);
          } else {
            page.append(el, space);
          }

          if (latexModal) latexModal.classList.remove("show");
          page.focus();
          const newRange = document.createRange();
          newRange.setStart(space, 1);
          newRange.collapse(true);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(newRange);
          savedEditorRange = newRange.cloneRange();
        }
        if (latexModal) latexModal.classList.remove("show");
        pushHistory(true);
        saveState();
      });
    }

    // Click inside editor to edit LaTeX or Image
    page.addEventListener("click", e => {
      const ltx = e.target.closest(".latex-inline, .latex-block");
      if (ltx) {
        saveEditorSelection();
        editingLatexEl = ltx;
        latexInput.value = ltx.getAttribute("data-latex") || "";
        latexDisplayToggle.checked = ltx.classList.contains("latex-block");
        renderLatexInto(latexPreview, latexInput.value, latexDisplayToggle.checked);
        latexModal.classList.add("show");
        return;
      }
      if (e.target.tagName === "AUDIO") return;
      if (e.target.tagName === "IMG") {
        saveEditorSelection();
        editingImageEl = e.target;
        const fig = editingImageEl.closest("figure.ch-fig");
        document.getElementById("imgWidthInput").value = Math.round(editingImageEl.getBoundingClientRect().width || editingImageEl.width || 300);
        document.getElementById("imgAlignSelect").value = fig ? (fig.dataset.align || "left") : "left";
        document.getElementById("imgCaptionInput").value = fig && fig.querySelector("figcaption") ? fig.querySelector("figcaption").textContent : "";
        document.getElementById("imageModal").classList.add("show");
      }
    });

    // Image Insert & Options
    const insertImgBtn = document.getElementById("insertImageButton");
    if (insertImgBtn) {
      insertImgBtn.addEventListener("mousedown", e => e.preventDefault());
      insertImgBtn.addEventListener("click", () => {
        saveEditorSelection();
        if (imageInput) imageInput.click();
        closeMenus();
      });
    }
    if (imageInput) {
      imageInput.addEventListener("change", e => {
        const file = e.target.files[0];
        if (!file) return;
        const r = new FileReader();
        r.onload = ev => {
          const fig = document.createElement("figure");
          fig.className = "ch-fig";
          fig.dataset.align = "left";
          fig.contentEditable = "false";
          const img = document.createElement("img");
          img.src = ev.target.result;
          img.style.width = "320px";
          fig.appendChild(img);

          const space = document.createTextNode(" ");

          if (restoreEditorSelection()) {
            const range = window.getSelection().getRangeAt(0);
            range.deleteContents();
            range.insertNode(space);
            range.insertNode(fig);
          } else {
            page.append(fig, space);
          }

          page.focus();
          const newRange = document.createRange();
          newRange.setStart(space, 1);
          newRange.collapse(true);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(newRange);
          savedEditorRange = newRange.cloneRange();

          pushHistory(true);
          saveState();
        };
        r.readAsDataURL(file);
        imageInput.value = "";
      });
    }

    // Audio insert: a small inline player, followed by one space
    const insertAudioBtn = document.getElementById("insertAudioButton");
    const audioInput = document.getElementById("audioInput");
    if (insertAudioBtn && audioInput) {
      insertAudioBtn.addEventListener("mousedown", e => e.preventDefault());
      insertAudioBtn.addEventListener("click", () => {
        saveEditorSelection();
        audioInput.click();
        closeMenus();
      });
      audioInput.addEventListener("change", e => {
        const file = e.target.files[0];
        if (!file) return;
        // Big sounds get copied into every save, so keep clips small
        const AUDIO_LIMIT = 4 * 1024 * 1024;
        if (file.size > AUDIO_LIMIT) {
          audioInput.value = "";
          showErrorPopup("too big for charoite", "that sound is over 4 MB");
          return;
        }
        const r = new FileReader();
        r.onload = ev => {
          const fig = document.createElement("figure");
          fig.className = "ch-audio";
          fig.dataset.align = "left";
          fig.dataset.name = file.name;
          fig.contentEditable = "false";
          const audio = document.createElement("audio");
          audio.controls = true;
          audio.preload = "none";
          audio.src = ev.target.result;
          fig.appendChild(audio);

          const space = document.createTextNode(" ");
          if (restoreEditorSelection()) {
            const range = window.getSelection().getRangeAt(0);
            range.deleteContents();
            range.insertNode(space);
            range.insertNode(fig);
          } else {
            page.append(fig, space);
          }

          page.focus();
          const newRange = document.createRange();
          newRange.setStart(space, 1);
          newRange.collapse(true);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(newRange);
          savedEditorRange = newRange.cloneRange();

          pushHistory(true);
          saveState();
        };
        r.readAsDataURL(file);
        audioInput.value = "";
      });
    }

    const imgModal = document.getElementById("imageModal");
    const imgCancelBtn = document.getElementById("imgCancelBtn");
    if (imgCancelBtn) imgCancelBtn.addEventListener("click", () => imgModal && imgModal.classList.remove("show"));
    const imgDeleteBtn = document.getElementById("imgDeleteBtn");
    if (imgDeleteBtn) {
      imgDeleteBtn.addEventListener("click", () => {
        if (editingImageEl) {
          const fig = editingImageEl.closest("figure.ch-fig");
          (fig || editingImageEl).remove();
          editingImageEl = null;
          pushHistory(true);
          saveState();
        }
        if (imgModal) imgModal.classList.remove("show");
      });
    }
    const imgApplyBtn = document.getElementById("imgApplyBtn");
    if (imgApplyBtn) {
      imgApplyBtn.addEventListener("click", () => {
        if (!editingImageEl) return;
        const wInput = document.getElementById("imgWidthInput");
        const alignSel = document.getElementById("imgAlignSelect");
        const capInput = document.getElementById("imgCaptionInput");
        const w = Math.max(20, parseInt(wInput && wInput.value, 10) || 300);
        const align = (alignSel && alignSel.value) || "left";
        const cap = capInput ? capInput.value.trim() : "";
        let fig = editingImageEl.closest("figure.ch-fig");
        if (!fig) {
          fig = document.createElement("figure");
          fig.className = "ch-fig";
          fig.contentEditable = "false";
          editingImageEl.replaceWith(fig);
          fig.appendChild(editingImageEl);
        }
        editingImageEl.style.width = w + "px";
        fig.dataset.align = align;
        let fc = fig.querySelector("figcaption");
        if (cap) {
          if (!fc) { fc = document.createElement("figcaption"); fig.appendChild(fc); }
          fc.textContent = cap;
        } else if (fc) fc.remove();
        if (imgModal) imgModal.classList.remove("show");
        pushHistory(true);
        saveState();
      });
    }

    // --- Export Options & Fixed Export Engine ---
    const exportModal = document.getElementById("exportModal");
    const exportOptsBtn = document.getElementById("exportOptionsButton");
    if (exportOptsBtn) {
      exportOptsBtn.addEventListener("click", () => {
        closeMenus();
        const themeSel = document.getElementById("exportThemeSelect");
        const scaleSel = document.getElementById("exportScaleSelect");
        const showPageToggle = document.getElementById("exportShowPageToggle");
        const ditherToggle = document.getElementById("gifDitherToggle");
        if (themeSel) themeSel.value = exportOptions.theme;
        if (scaleSel) scaleSel.value = String(exportOptions.scale);
        if (showPageToggle) showPageToggle.checked = exportOptions.showPage !== false;
        if (ditherToggle) ditherToggle.checked = exportOptions.gifDither;
        const blendToggle = document.getElementById("blendPagesToggle");
        if (blendToggle) blendToggle.checked = Boolean(exportOptions.blendPages);
        if (exportModal) exportModal.classList.add("show");
      });
    }
    const exportOptsDoneBtn = document.getElementById("exportOptsDoneBtn");
    if (exportOptsDoneBtn) {
      exportOptsDoneBtn.addEventListener("click", () => {
        const themeSel = document.getElementById("exportThemeSelect");
        const scaleSel = document.getElementById("exportScaleSelect");
        const showPageToggle = document.getElementById("exportShowPageToggle");
        const ditherToggle = document.getElementById("gifDitherToggle");
        if (themeSel) exportOptions.theme = themeSel.value;
        if (scaleSel) exportOptions.scale = parseInt(scaleSel.value, 10) || 2;
        if (showPageToggle) exportOptions.showPage = showPageToggle.checked;
        if (ditherToggle) exportOptions.gifDither = ditherToggle.checked;
        const blendToggle = document.getElementById("blendPagesToggle");
        if (blendToggle) exportOptions.blendPages = blendToggle.checked;
        if (exportModal) exportModal.classList.remove("show");
        saveUiSettings();
      });
    }

    // Plain .txt export
    const exportTxtBtn = document.getElementById("exportTxtButton");
    if (exportTxtBtn) {
      exportTxtBtn.addEventListener("click", async () => {
        closeMenus();
        const base = ((documentName && documentName.value.trim()) || "untitled").replace(/[\\/:*?"<>|]/g, "_");
        const text = (page.innerText || "").replace(/\u00a0/g, " ");
        await saveBlobFile(new Blob([text], { type: "text/plain;charset=utf-8" }), base + ".txt", "text/plain", "Text file");
      });
    }

    function buildExportDocumentStyle(isLight, showPage, fontFamilyCss, includeFontFace) {
      const bg = isLight ? "#ffffff" : "#17121f";
      const card = isLight ? "#ffffff" : "#211a29";
      const border = isLight ? "#dcd3e8" : "#3c2c4b";
      const fg = isLight ? "#1f1926" : "#eee5f8";
      const accent = isLight ? "#6b43a6" : "#c8a9ed";
      const fontSizeCss = getComputedStyle(page).fontSize || "16px";
      const lineHeightCss = getComputedStyle(page).lineHeight || "1.65";
      const fontFaceRule = includeFontFace && customFontData
        ? `@font-face { font-family: "luni-custom-font"; src: url("${customFontData}"); }`
        : "";
      return `
        ${fontFaceRule}
        @page { size: A4; margin: 16mm; }
        html, body {
          margin: 0;
          padding: ${showPage ? "12px" : "0"};
          background: ${showPage ? bg : card};
          color: ${fg};
          font-family: ${fontFamilyCss};
          font-size: ${fontSizeCss};
          line-height: ${lineHeightCss};
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }
        .page {
          width: auto;
          min-height: 0;
          padding: ${showPage ? "24px 28px" : "12px"};
          background: ${card};
          border: ${showPage ? `1px solid ${border}` : "0"};
          border-radius: ${showPage ? "4px" : "0"};
          box-shadow: none;
          white-space: pre-wrap;
          overflow-wrap: break-word;
          line-height: ${lineHeightCss};
          font-family: ${fontFamilyCss};
          font-size: ${fontSizeCss};
          color: ${fg};
        }
        .page div, .page li, .page h1, .page h2, .page blockquote { text-align: start; }
        .ch-spoiler { background: #3c2c4b; color: transparent; border-radius: 3px; padding: 0 2px; }
        h1 { font-size: 1.75em; margin: 0.5em 0 0.25em; color: ${accent}; line-height: 1.25; }
        h2 { font-size: 1.35em; margin: 0.5em 0 0.25em; color: ${accent}; line-height: 1.3; }
        h1, h2, blockquote, figure, .latex-block, img { break-inside: avoid; page-break-inside: avoid; }
        mjx-assistive-mml { display: none !important; }
        code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; background: ${isLight ? "#f0ebf8" : "#17121f"}; border: 1px solid ${border}; padding: 1px 4px; border-radius: 3px; color: ${isLight ? "#4c2a85" : "#e4c9ff"}; }
        blockquote { border-inline-start: 3px solid ${accent}; background: rgba(157, 122, 199, 0.08); padding: 6px 14px; margin: 0.5em 0; border-start-end-radius: 6px; border-end-end-radius: 6px; }
        ul, ol { margin: 0.35em 0; padding-inline-start: 1.4em; }
        .latex-inline, .latex-block { display: inline-flex; align-items: center; background: rgba(157, 122, 199, 0.11); border: 1px solid rgba(157, 122, 199, 0.3); color: ${fg}; border-radius: 4px; padding: 1px 6px; vertical-align: middle; }
        .latex-block { display: flex; justify-content: center; padding: 10px 14px; margin: 8px 0; }
        .latex-inline svg, .latex-block svg { max-width: 100%; height: auto; color: currentColor; fill: currentColor; }
        figure.ch-fig { display: inline-block; vertical-align: bottom; margin: 4px 0; max-width: 100%; }
        figure.ch-audio { display: block; margin: 6px 0; }
        figure.ch-audio audio { display: none; }
        figure.ch-audio::after { content: "\\266A  " attr(data-name); font-size: 0.9em; opacity: 0.8; }
        figure.ch-fig[data-align="center"] { text-align: center; }
        figure.ch-fig[data-align="right"] { text-align: right; }
        figure.ch-fig[data-align="center"], figure.ch-fig[data-align="right"] { display: block; }
        figure.ch-fig figcaption { font-size: 0.85em; opacity: 0.78; margin-top: 4px; }
        img { max-width: 100%; height: auto; border-radius: 4px; }
      `;
    }

    async function renderExportCanvas() {
      const scale = exportOptions.scale || 2;
      const isLight = exportOptions.theme === "light";
      const showPage = exportOptions.showPage !== false;
      const bg = isLight ? "#ffffff" : "#17121f";
      const card = isLight ? "#ffffff" : "#211a29";
      const fontFamilyCss = customFontData
        ? `"luni-custom-font", ${getComputedStyle(page).fontFamily}`
        : getComputedStyle(page).fontFamily;

      const width = Math.max(640, Math.min(960, page.clientWidth || 800));
      const margin = 32;

      const clone = page.cloneNode(true);
      clone.removeAttribute("contenteditable");
      clone.querySelectorAll("mjx-assistive-mml").forEach(m => m.remove());
      clone.style.margin = "0";
      clone.style.minHeight = "0";
      clone.style.maxWidth = "none";

      const styleCss = buildExportDocumentStyle(isLight, showPage, fontFamilyCss, true);

      const frame = document.createElement("div");
      frame.className = "export-frame";
      Object.assign(frame.style, {
        boxSizing: "border-box",
        display: "flow-root",
        width: width + "px",
        padding: margin + "px",
        background: showPage ? bg : card,
        color: isLight ? "#1f1926" : "#eee5f8",
        fontFamily: fontFamilyCss,
        fontSize: getComputedStyle(page).fontSize,
        lineHeight: getComputedStyle(page).lineHeight
      });
      frame.appendChild(clone);
      const frameCss = styleCss + " .export-frame * { box-sizing: border-box; }";

      const host = document.createElement("div");
      host.style.cssText = "position:fixed;left:-10000px;top:0;";
      const shadow = host.attachShadow({ mode: "open" });
      const styleEl = document.createElement("style");
      styleEl.textContent = frameCss;
      shadow.append(styleEl, frame);
      document.body.appendChild(host);
      await Promise.all([...frame.querySelectorAll("img")].map(i => i.decode().catch(() => {})));
      if (document.fonts) await document.fonts.ready;
      const height = Math.ceil(frame.getBoundingClientRect().height);
      const htmlStr = new XMLSerializer().serializeToString(frame);
      host.remove();

      const drawHeight = Math.ceil(height * 1.25) + 100;
      const svg = `
        <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${drawHeight}">
          <foreignObject width="100%" height="100%">
            <div xmlns="http://www.w3.org/1999/xhtml">
              <style>${frameCss}</style>
              ${htmlStr}
            </div>
          </foreignObject>
        </svg>`;

      const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error("Could not render export."));
        img.src = url;
      });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(drawHeight * scale));
      const ctx = canvas.getContext("2d");
      ctx.scale(scale, scale);
      ctx.fillStyle = showPage ? bg : card;
      ctx.fillRect(0, 0, width, drawHeight);
      ctx.drawImage(img, 0, 0, width, drawHeight);
      return trimBottom(canvas, showPage ? margin * scale : (margin + 12) * scale);
    }

    function trimBottom(canvas, keep) {
      const w = canvas.width, h = canvas.height;
      const ctx = canvas.getContext("2d");
      const bgPixel = ctx.getImageData(0, h - 1, 1, 1).data;
      let last = h - 1;
      for (; last > 0; last--) {
        const row = ctx.getImageData(0, last, w, 1).data;
        let differs = false;
        for (let i = 0; i < row.length; i += 4) {
          if (Math.abs(row[i] - bgPixel[0]) + Math.abs(row[i + 1] - bgPixel[1]) + Math.abs(row[i + 2] - bgPixel[2]) > 3) {
            differs = true;
            break;
          }
        }
        if (differs) break;
      }
      const out = document.createElement("canvas");
      out.width = w;
      out.height = Math.min(h, Math.round(last + 1 + keep));
      out.getContext("2d").drawImage(canvas, 0, 0);
      return out;
    }

    function encodeGif332(canvas, dither) {
      const maxD = 1400;
      let w = canvas.width, h = canvas.height, src = canvas;
      if (w > maxD || h > maxD) {
        const r = Math.min(maxD / w, maxD / h);
        w = Math.max(1, Math.round(w * r));
        h = Math.max(1, Math.round(h * r));
        src = document.createElement("canvas");
        src.width = w;
        src.height = h;
        src.getContext("2d").drawImage(canvas, 0, 0, w, h);
      }
      const id = src.getContext("2d").getImageData(0, 0, w, h);
      const data = new Float32Array(id.data);
      const idx = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const r = Math.max(0, Math.min(255, data[i]));
          const g = Math.max(0, Math.min(255, data[i + 1]));
          const b = Math.max(0, Math.min(255, data[i + 2]));
          const rq = Math.round(r / 36.4) * 36.4;
          const gq = Math.round(g / 36.4) * 36.4;
          const bq = Math.round(b / 85) * 85;
          idx[y * w + x] = ((Math.min(7, Math.round(r / 36.4))) << 5) | ((Math.min(7, Math.round(g / 36.4))) << 2) | (Math.min(3, Math.round(b / 85)));
          if (dither) {
            const er = r - rq, eg = g - gq, eb = b - bq;
            const add = (ox, oy, f) => {
              if (x + ox >= 0 && x + ox < w && y + oy >= 0 && y + oy < h) {
                const j = ((y + oy) * w + (x + ox)) * 4;
                data[j] += er * f;
                data[j + 1] += eg * f;
                data[j + 2] += eb * f;
              }
            };
            add(1, 0, 7 / 16);
            add(-1, 1, 3 / 16);
            add(0, 1, 5 / 16);
            add(1, 1, 1 / 16);
          }
        }
      }
      const out = [];
      let buf = 0, bits = 0;
      const write = (c, s) => {
        buf |= c << bits;
        bits += s;
        while (bits >= 8) {
          out.push(buf & 255);
          buf >>>= 8;
          bits -= 8;
        }
      };
      write(256, 9);
      for (let i = 0; i < idx.length; i++) {
        write(idx[i], 9);
        if (i > 0 && i % 200 === 0) write(256, 9);
      }
      write(257, 9);
      if (bits > 0) out.push(buf & 255);

      const bytes = [];
      const ws = s => { for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i)); };
      const ww = v => bytes.push(v & 255, (v >> 8) & 255);
      ws("GIF89a"); ww(w); ww(h); bytes.push(0xF7, 0, 0);
      for (let i = 0; i < 256; i++) {
        bytes.push(Math.round(((i >> 5) & 7) * 255 / 7), Math.round(((i >> 2) & 7) * 255 / 7), Math.round((i & 3) * 255 / 3));
      }
      bytes.push(0x2C); ww(0); ww(0); ww(w); ww(h); bytes.push(0, 8);
      for (let i = 0; i < out.length;) {
        const len = Math.min(255, out.length - i);
        bytes.push(len);
        for (let j = 0; j < len; j++) bytes.push(out[i + j]);
        i += len;
      }
      bytes.push(0, 0x3B);
      return new Blob([new Uint8Array(bytes)], { type: "image/gif" });
    }

    function canvasToSafeBlob(canvas, mime, quality) {
      return new Promise((resolve, reject) => {
        try {
          canvas.toBlob(blob => {
            if (blob) return resolve(blob);
            reject(new Error("Could not encode image."));
          }, mime, quality);
        } catch (err) {
          try {
            const dataUrl = canvas.toDataURL(mime, quality);
            const cleanImg = new Image();
            cleanImg.onload = () => {
              const cleanCanvas = document.createElement("canvas");
              cleanCanvas.width = canvas.width;
              cleanCanvas.height = canvas.height;
              const cCtx = cleanCanvas.getContext("2d");
              cCtx.drawImage(cleanImg, 0, 0);
              cleanCanvas.toBlob(blob => {
                if (blob) resolve(blob);
                else reject(err);
              }, mime, quality);
            };
            cleanImg.onerror = () => reject(err);
            cleanImg.src = dataUrl;
          } catch {
            reject(err);
          }
        }
      });
    }
    async function doExportImage(fmt) {
      closeMenus();
      const base = ((documentName && documentName.value.trim()) || "untitled").replace(/[\\/:*?"<>|]/g, "_");
      try {
        const canvas = await renderExportCanvas();
        if (fmt === "png") {
          const blob = await canvasToSafeBlob(canvas, "image/png");
          if (blob) await saveBlobFile(blob, base + ".png", "image/png", "PNG image");
        } else if (fmt === "jpg") {
          const blob = await canvasToSafeBlob(canvas, "image/jpeg", 0.92);
          if (blob) await saveBlobFile(blob, base + ".jpg", "image/jpeg", "JPEG image");
        } else if (fmt === "gif") {
          const blob = encodeGif332(canvas, exportOptions.gifDither);
          await saveBlobFile(blob, base + ".gif", "image/gif", "GIF image");
        }
      } catch (err) {
        showErrorPopup("export failed", err && err.message ? err.message : "Could not render export.");
      }
    }

    const exportPngBtn = document.getElementById("exportPngButton");
    const exportJpgBtn = document.getElementById("exportJpgButton");
    const exportGifBtn = document.getElementById("exportGifButton");
    const exportPdfBtn = document.getElementById("exportPdfButton");
    if (exportPngBtn) exportPngBtn.addEventListener("click", () => doExportImage("png"));
    if (exportJpgBtn) exportJpgBtn.addEventListener("click", () => doExportImage("jpg"));
    if (exportGifBtn) exportGifBtn.addEventListener("click", () => doExportImage("gif"));

    if (exportPdfBtn) {
      exportPdfBtn.addEventListener("click", () => {
        closeMenus();
        const bridge = window.AndroidDownloadBridge;
        const isLight = exportOptions.theme === "light";
        const showPage = exportOptions.showPage !== false;
        const fontFamilyCss = customFontData
          ? `"luni-custom-font", ${getComputedStyle(page).fontFamily}`
          : getComputedStyle(page).fontFamily;
        const clone = page.cloneNode(true);
        clone.removeAttribute("contenteditable");
        clone.querySelectorAll("mjx-assistive-mml").forEach(m => m.remove());
        let styleCss = buildExportDocumentStyle(isLight, showPage, fontFamilyCss, true);
        if (exportOptions.blendPages) {
          // Blended: side margins and lines run straight through every page break.
          const outer = showPage ? (isLight ? "#ffffff" : "#17121f") : (isLight ? "#ffffff" : "#211a29");
          styleCss += `
            @page { margin: 0; }
            html, body { margin: 0; padding: 0; background: ${outer}; }
            .page {
              /* top and bottom only show on the very first and last page */
              margin: ${showPage ? "10mm 10mm" : "0"};
              border-radius: ${showPage ? "4px" : "0"};
              padding: 0 10mm;
              -webkit-box-decoration-break: slice;
              box-decoration-break: slice;
            }
            .sheet-table { width: 100%; table-layout: fixed; border-collapse: collapse; }
            .sheet-table td { padding: 0; }
            .sheet-space { height: 14mm; }`;
        } else {
          // Separate: a full sheet frame on every page, like a word processor.
          const outer = showPage ? (isLight ? "#ffffff" : "#17121f") : (isLight ? "#ffffff" : "#211a29");
          styleCss += `
            @page { margin: 0; }
            html { margin: 0; padding: 0; background: ${outer}; }
            body { margin: 0; padding: 0; background: transparent; }
            .page { margin: 0; padding: 0; border: 0; border-radius: 0; background: transparent; }
            .sheet-frame {
              position: fixed; top: 10mm; bottom: 10mm; left: 10mm; right: 10mm; z-index: -1;
              background: ${isLight ? "#ffffff" : "#211a29"};
              border: 1px solid ${isLight ? "#c9bfd6" : "#3c2c4b"};
              border-radius: 4px;
            }
            .sheet-table { width: 100%; table-layout: fixed; border-collapse: collapse; }
            .sheet-table td { padding: 0 18mm; }
            .sheet-space { height: 18mm; }`;
        }
        // The table's head and foot repeat on each page, leaving top and bottom room.
        const table = document.createElement("table");
        table.className = "sheet-table";
        const space = '<tr><td><div class="sheet-space"></div></td></tr>';
        table.innerHTML = `<thead>${space}</thead><tfoot>${space}</tfoot><tbody><tr><td></td></tr></tbody>`;
        const cell = table.querySelector("tbody td");
        let printContent = clone;
        if (exportOptions.blendPages) {
          // Table goes inside the page, so the side lines still run straight through.
          cell.append(...clone.childNodes);
          clone.appendChild(table);
        } else {
          printContent = document.createElement("div");
          if (showPage) {
            const sheet = document.createElement("div");
            sheet.className = "sheet-frame";
            printContent.appendChild(sheet);
          }
          cell.appendChild(clone);
          printContent.appendChild(table);
        }
        if (bridge) {
          const name = (documentName && documentName.value) || "Charoite";
          const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${styleCss}
            * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }</style></head><body>${printContent.outerHTML}</body></html>`;
          bridge.printHtmlDocument(html, name);
          return;
        }
        // Browser: print from a hidden frame, so no new tab opens.
        document.getElementById("printFrame")?.remove();
        const frame = document.createElement("iframe");
        frame.id = "printFrame";
        frame.setAttribute("aria-hidden", "true");
        frame.style.cssText = "position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0;";
        document.body.appendChild(frame);

        const name = (documentName && documentName.value) || "Charoite";
        const doc = frame.contentDocument;
        doc.open();
        doc.write("<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body></body></html>");
        doc.close();
        doc.title = name;
        const style = doc.createElement("style");
        style.textContent = styleCss;
        doc.head.appendChild(style);
        doc.body.appendChild(doc.importNode(printContent, true));

        const triggerPrint = async () => {
          await Promise.all([...doc.images].map(i => i.decode().catch(() => {})));
          await doc.fonts.ready;
          const oldTitle = document.title;
          document.title = name;
          frame.contentWindow.addEventListener("afterprint", () => { document.title = oldTitle; }, { once: true });
          frame.contentWindow.focus();
          frame.contentWindow.print();
        };
        setTimeout(triggerPrint, 150);
      });
    }

    let isComposingText = false;

    function wrapLooseLines() {
      const isBlock = n => n.nodeType === 1 && /^(DIV|P|UL|OL|H[1-6]|BLOCKQUOTE|PRE|TABLE|HR)$/.test(n.tagName);
      const runs = [];
      let run = [];
      const endRun = () => {
        if (run.some(n => n.nodeType === 1 || n.textContent.trim())) runs.push(run);
        run = [];
      };
      page.childNodes.forEach(n => {
        if (isBlock(n)) { endRun(); return; }
        run.push(n);
        if (n.nodeName === "BR") endRun();
      });
      endRun();
      if (!runs.length) return;

      const sel = window.getSelection();
      let node = sel.anchorNode, offset = sel.anchorOffset, after = false;
      const hadCursor = node && page.contains(node);
      if (node === page) {
        after = offset >= page.childNodes.length;
        node = after ? page.lastChild : page.childNodes[offset];
      }
      const onPage = sel.anchorNode === page;

      runs.forEach(nodes => {
        const line = document.createElement("div");
        page.insertBefore(line, nodes[0]);
        nodes.forEach(n => line.appendChild(n));
      });

      if (hadCursor && node) {
        const range = document.createRange();
        if (!onPage) range.setStart(node, offset);
        else if (after && node.nodeName !== "BR") range.setStartAfter(node);
        else range.setStartBefore(node);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }

    function directionOf(el) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let rtl = 0, ltr = 0, first = null;
      while (walker.nextNode()) {
        const textNode = walker.currentNode;
        if (textNode.parentElement.closest(".latex-inline, .latex-block")) continue;
        for (const letter of textNode.textContent.match(/\p{L}/gu) || []) {
          const isRtl = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/.test(letter);
          if (isRtl) rtl++; else ltr++;
          if (!first) first = isRtl ? "rtl" : "ltr";
        }
      }
      if (rtl === ltr) return first;
      return rtl > ltr ? "rtl" : "ltr";
    }

    function updateTextDirection() {
      page.dir = "ltr";
      if (!isComposingText) wrapLooseLines();
      page.querySelectorAll("div, ul, ol, li, h1, h2, blockquote").forEach(el => {
        if (el.closest(".latex-inline, .latex-block")) return;
        const dir = directionOf(el);
        if (!dir) el.removeAttribute("dir");
        else if (el.getAttribute("dir") !== dir) el.setAttribute("dir", dir);
      });
    }
    page.addEventListener("compositionstart", () => { isComposingText = true; });
    page.addEventListener("compositionend", () => { isComposingText = false; updateTextDirection(); });
    page.addEventListener("input", updateTextDirection);

    async function saveUiSettings() {
      await dbSet(UI_SETTINGS_KEY, { autoUnicodeEnabled, symbolBarVisible, activeSymbolCategory, exportOptions });
    }

    async function saveState() {
      await dbSet(DOC_STATE_KEY, {
        content: page.innerHTML,
        name: documentName ? documentName.value : "untitled",
        fontSize: page.style.fontSize || "16px",
        customFontName, customFontData,
        customPresets,
        encryptEnabled, encryptVerifyPassword, encryptPassword,
        historyStack: savableHistory(historyStack),
        historyIndex
      });
    }

    page.addEventListener("keydown", e => {
      if (e.key === "Backspace" && lastAutoConversion) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount && sel.isCollapsed) {
          const range = sel.getRangeAt(0);
          if (range.startContainer === lastAutoConversion.node && range.startOffset === lastAutoConversion.endOffset) {
            const text = lastAutoConversion.node.nodeValue || "";
            const currentSlice = text.slice(lastAutoConversion.startOffset, lastAutoConversion.endOffset);
            if (currentSlice === lastAutoConversion.converted) {
              e.preventDefault();
              lastAutoConversion.node.nodeValue =
                text.slice(0, lastAutoConversion.startOffset) +
                lastAutoConversion.raw +
                text.slice(lastAutoConversion.endOffset);
              const restored = lastAutoConversion.startOffset + lastAutoConversion.raw.length;
              const nr = document.createRange();
              nr.setStart(lastAutoConversion.node, restored);
              nr.collapse(true);
              sel.removeAllRanges();
              sel.addRange(nr);
              lastAutoConversion = null;
              updateTextDirection();
              saveState();
              return;
            }
          }
        }
        lastAutoConversion = null;
      } else if (e.key !== "Shift" && e.key !== "Control" && e.key !== "Alt" && e.key !== "Meta") {
        lastAutoConversion = null;
      }
    });

    page.addEventListener("input", e => {
      if (e.inputType === "insertText" || !e.inputType) tryAutoConvertBeforeCaret();
      updateTextDirection();
      pushHistory(false);
    });
    if (documentName) {
      documentName.addEventListener("input", saveState);
    }

    document.addEventListener("keydown", e => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "s") { e.preventDefault(); const sb = document.getElementById("saveButton"); if (sb) sb.click(); }
      else if (k === "f") { e.preventDefault(); const fb = document.getElementById("findButton"); if (fb) fb.click(); }
      else if (k === "b") { e.preventDefault(); execFmt("bold"); }
      else if (k === "i") { e.preventDefault(); execFmt("italic"); }
      else if (k === "u") { e.preventDefault(); execFmt("underline"); }
      else if (k === "z" && document.activeElement === page) {
        e.preventDefault();
        if (e.shiftKey) doRedo(); else doUndo();
      } else if (k === "y" && document.activeElement === page) {
        e.preventDefault(); doRedo();
      }
    });

    (async function init() {
      const ui = await dbGet(UI_SETTINGS_KEY);
      if (ui) {
        autoUnicodeEnabled = Boolean(ui.autoUnicodeEnabled);
        symbolBarVisible = Boolean(ui.symbolBarVisible);
        if (ui.activeSymbolCategory) activeSymbolCategory = ui.activeSymbolCategory;
        if (ui.exportOptions) exportOptions = { ...exportOptions, ...ui.exportOptions };
      }
      if (symbolBar) symbolBar.classList.toggle("show", symbolBarVisible);
      const paletteItem = document.getElementById("paletteToggleItem");
      const autoTypeItem = document.getElementById("autoTypeToggleItem");
      if (paletteItem) paletteItem.classList.toggle("active-item", symbolBarVisible);
      applyUiOptionStates();

      const st = await dbGet(DOC_STATE_KEY);
      if (st) {
        page.innerHTML = st.content || "";
        if (documentName) documentName.value = st.name || "untitled";
        page.style.fontSize = st.fontSize || "16px";
        if (fontSizeInput) fontSizeInput.value = parseInt(st.fontSize || "16", 10);
        if (Array.isArray(st.customPresets)) customPresets = st.customPresets;
        encryptEnabled = Boolean(st.encryptEnabled);
        encryptVerifyPassword = Boolean(st.encryptVerifyPassword);
        encryptPassword = st.encryptPassword || "";
        if (st.customFontName && st.customFontData) installCustomFont(st.customFontName, st.customFontData);
        if (Array.isArray(st.historyStack) && st.historyStack.length) {
          historyStack = st.historyStack;
          historyIndex = Math.max(0, Math.min(st.historyIndex, historyStack.length - 1));
        } else { historyStack = [page.innerHTML]; historyIndex = 0; }
      } else {
        historyStack = [page.innerHTML];
        historyIndex = 0;
      }
      updateEncryptUI();
      updateUndoRedoUI();
      renderSymbolStrip(activeSymbolCategory);
      updateTextDirection();
      await waitForMathJaxReady();
      rerenderAllLatex();
    })();