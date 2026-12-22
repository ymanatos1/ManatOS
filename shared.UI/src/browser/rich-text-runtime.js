/**
 * Reusable canonical rich-text field runtime.
 *
 * The persisted/CTX value is always the backing textarea string. Milkdown is a
 * presentation/editor adapter only; its document model never enters CTX.
 *
 * Crepe is loaded from the locally built browser bundle. Keeping its complete
 * dependency graph in one bundle prevents duplicate keyed ProseMirror plugin
 * instances and also makes the editor version follow the repository lockfile.
 */
(() => {
  const MILKDOWN_CREPE_MODULE = '/_manatos/rich-text/rich-text-crepe-entry.js';
  const MILKDOWN_CREPE_STYLE = '/_manatos/rich-text/rich-text-crepe-entry.css';
  const states = new WeakMap();
  let crepeModulePromise = null;

  const escapeHtml = (value) =>
    String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');

  const safeMarkdownPreview = (markdown) => {
    const lines = escapeHtml(markdown).split(/\r?\n/);
    const rendered = [];
    let inList = false;
    let inCode = false;
    for (const rawLine of lines) {
      const line = rawLine;
      if (line.startsWith('```')) {
        if (inList) {
          rendered.push('</ul>');
          inList = false;
        }
        rendered.push(inCode ? '</code></pre>' : '<pre><code>');
        inCode = !inCode;
        continue;
      }
      if (inCode) {
        rendered.push(`${line}\n`);
        continue;
      }
      const listMatch = line.match(/^[-*+]\s+(.+)$/);
      if (listMatch) {
        if (!inList) {
          rendered.push('<ul>');
          inList = true;
        }
        rendered.push(`<li>${listMatch[1]}</li>`);
        continue;
      }
      if (inList) {
        rendered.push('</ul>');
        inList = false;
      }
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        const level = heading[1].length;
        rendered.push(`<h${level}>${heading[2]}</h${level}>`);
      } else if (!line.trim()) {
        rendered.push('');
      } else {
        rendered.push(`<p>${line}</p>`);
      }
    }
    if (inList) rendered.push('</ul>');
    if (inCode) rendered.push('</code></pre>');
    return rendered
      .join('\n')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+?)\*/g, '$1<em>$2</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(
        /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
        '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
      );
  };

  const publish = (source) => {
    source.dispatchEvent(new Event('input', { bubbles: true }));
    source.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const ensureCrepeStyle = () => {
    if (document.head.querySelector(`link[data-manatos-rich-text-style="${MILKDOWN_CREPE_STYLE}"]`))
      return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = MILKDOWN_CREPE_STYLE;
    link.dataset.manatosRichTextStyle = MILKDOWN_CREPE_STYLE;
    document.head.append(link);
  };

  const loadCrepeModule = () => {
    ensureCrepeStyle();
    crepeModulePromise ||= import(MILKDOWN_CREPE_MODULE).catch((error) => {
      crepeModulePromise = null; // A later Visual request can retry the missing asset.
      throw error;
    });
    return crepeModulePromise;
  };

  const safeDestroyCrepe = async (crepe) => {
    try {
      await crepe?.destroy?.();
    } catch (error) {
      console.warn('[ManatOS] Rich-text editor cleanup failed.', error);
    }
  };

  const destroyVisualEditor = (state) => {
    // Invalidate callbacks synchronously. A subsequent Visual activation waits
    // for cleanup before reusing this container.
    state.editorGeneration += 1;
    const crepe = state.crepe;
    const precedingCreate = state.createPromise;
    const precedingCleanup = state.cleanupPromise;
    state.crepe = null;
    state.editorView = null;
    state.visualReadyValue = null;
    state.visualReadyReadOnly = null;
    state.pendingValue = null;
    state.pendingReadOnly = null;
    const cleanup = (async () => {
      if (precedingCreate) await precedingCreate;
      if (precedingCleanup) await precedingCleanup;
      await safeDestroyCrepe(crepe);
      state.visual.replaceChildren();
    })();
    state.cleanupPromise = cleanup;
    void cleanup.finally(() => {
      if (state.cleanupPromise === cleanup) state.cleanupPromise = null;
    });
  };

  // Crepe debounces markdownUpdated. A boundary read must include a typed
  // character even if its ordinary notification has not arrived yet.
  const synchronizeMarkdown = (state, markdown) => {
    if (state.renderedMarkdown === markdown) return;
    state.renderedMarkdown = markdown;
    if (state.source.value === markdown) return;
    state.source.value = markdown;
    state.visualReadyValue = markdown;
    publish(state.source);
  };

  const createVisualEditor = async (root, state) => {
    if (state.disposed) return;
    const requestedMarkdown = state.source.value;
    const requestedReadOnly = state.source.readOnly;
    if (
      state.visualReadyValue === requestedMarkdown &&
      state.visualReadyReadOnly === requestedReadOnly
    )
      return;
    if (
      state.createPromise &&
      state.pendingValue === requestedMarkdown &&
      state.pendingReadOnly === requestedReadOnly
    )
      return state.createPromise;

    const generation = ++state.editorGeneration;
    const precedingCreate = state.createPromise;
    const precedingCleanup = state.cleanupPromise;
    const create = (async () => {
      if (precedingCreate) await precedingCreate;
      if (precedingCleanup) await precedingCleanup;
      if (generation !== state.editorGeneration || state.disposed || state.mode !== 'visual')
        return;
      if (state.crepe) {
        const previous = state.crepe;
        state.crepe = null;
        state.visualReadyValue = null;
        state.visualReadyReadOnly = null;
        await safeDestroyCrepe(previous);
        if (generation !== state.editorGeneration || state.disposed || state.mode !== 'visual')
          return;
        state.visual.replaceChildren();
      }

      if (requestedReadOnly) {
        state.visual.textContent = state.source.value;
        state.visual.classList.add('is-readonly-fallback');
        state.visualReadyValue = requestedMarkdown;
        state.visualReadyReadOnly = true;
        return;
      }

      let crepe = null;
      try {
        const { Crepe, editorViewCtx, Selection } = await loadCrepeModule();
        if (generation !== state.editorGeneration || state.disposed || state.mode !== 'visual')
          return;
        crepe = new Crepe({ root: state.visual, defaultValue: requestedMarkdown });
        crepe.on((listener) => {
          listener.markdownUpdated((_ctx, markdown) => {
            if (
              state.disposed ||
              generation !== state.editorGeneration ||
              state.mode !== 'visual' ||
              !state.availableModes.has('visual') ||
              state.source.readOnly ||
              state.crepe !== crepe ||
              state.syncing
            )
              return;
            synchronizeMarkdown(state, markdown);
          });
        });
        await crepe.create();
        if (generation !== state.editorGeneration || state.disposed || state.mode !== 'visual') {
          await safeDestroyCrepe(crepe);
          return;
        }
        // The editor can normalize an untouched source. Compare against its
        // initial serialization, never replace clean Markdown just to capture.
        state.renderedMarkdown = crepe.getMarkdown();
        state.editorView = crepe.editor.action((ctx) => ctx.get(editorViewCtx));
        state.Selection = Selection;
        state.crepe = crepe;
        state.visualReadyValue = state.source.value;
        state.visualReadyReadOnly = false;
        state.visual.classList.remove('is-readonly-fallback');
        state.status.textContent = 'Markdown · Milkdown';
      } catch (error) {
        await safeDestroyCrepe(crepe);
        if (generation !== state.editorGeneration || state.disposed || state.mode !== 'visual')
          return;
        console.warn(
          '[ManatOS] Milkdown visual editor unavailable; Markdown source remains usable.',
          error,
        );
        state.visual.textContent = state.source.value;
        state.visual.classList.add('is-readonly-fallback');
        state.status.textContent = 'Markdown · source editor fallback';
        if (!state.source.readOnly) {
          state.mode = 'source';
          state.visual.classList.add('d-none');
          state.source.classList.remove('d-none');
          root.querySelectorAll('[data-rich-text-mode]').forEach((button) => {
            const active = button.getAttribute('data-rich-text-mode') === 'source';
            button.classList.toggle('btn-primary', active);
            button.classList.toggle('btn-outline-secondary', !active);
          });
        }
      }
    })();

    state.pendingValue = requestedMarkdown;
    state.pendingReadOnly = requestedReadOnly;
    state.createPromise = create;
    try {
      await create;
    } finally {
      if (state.createPromise === create) {
        state.createPromise = null;
        state.pendingValue = null;
        state.pendingReadOnly = null;
      }
    }
  };

  const rememberSharedHeight = (root, state) => {
    if (!window.ResizeObserver) return;
    state.resizeObserver = new ResizeObserver((entries) => {
      if (state.mode !== 'source' || state.source.classList.contains('d-none')) return;
      const entry = entries[entries.length - 1];
      const height = Math.round(entry?.borderBoxSize?.[0]?.blockSize || state.source.offsetHeight);
      if (!Number.isFinite(height) || height <= 0) return;
      const min = Number(root.dataset.richTextMinHeight ?? 100);
      const max = Number(root.dataset.richTextMaxHeight ?? 800);
      const lower = Number.isFinite(min) && min > 0 ? min : 100;
      const upper = Number.isFinite(max) && max >= lower ? max : Math.max(800, lower);
      const bounded = Math.max(lower, Math.min(upper, height));
      if (bounded === state.sharedHeight) return;
      state.sharedHeight = bounded;
      root.style.setProperty('--manatos-rich-text-height', `${bounded}px`);
    });
    state.resizeObserver.observe(state.source);
  };

  const setMode = (root, mode) => {
    const state = states.get(root);
    if (!state || state.disposed || !state.availableModes.has(mode)) return;
    if (state.mode === 'visual' && mode !== 'visual') destroyVisualEditor(state);
    state.mode = mode;
    root.querySelectorAll('[data-rich-text-mode]').forEach((button) => {
      const active = button.getAttribute('data-rich-text-mode') === mode;
      button.classList.toggle('btn-primary', active);
      button.classList.toggle('btn-outline-secondary', !active);
    });
    state.visual.classList.toggle('d-none', mode !== 'visual');
    state.source.classList.toggle('d-none', mode !== 'source');
    state.preview.classList.toggle('d-none', mode !== 'preview');
    if (mode === 'visual') void createVisualEditor(root, state);
    if (mode === 'preview') {
      state.preview.innerHTML = safeMarkdownPreview(state.source.value);
      state.previewReadyValue = state.source.value;
    }
  };

  const availableModesFor = (root) => {
    const requested = String(root.dataset.richTextModes || 'visual,markdown,preview')
      .split(',')
      .map((mode) => (mode.trim() === 'markdown' ? 'source' : mode.trim()))
      .filter((mode) => ['visual', 'source', 'preview'].includes(mode));
    return new Set(requested.length ? requested : ['source']);
  };

  const syncPolicy = (root, state) => {
    const available = availableModesFor(root);
    state.availableModes = available;
    root.querySelectorAll('[data-rich-text-mode]').forEach((button) => {
      button.hidden = available.size === 1 || !available.has(button.dataset.richTextMode);
    });

    const min = Number(root.dataset.richTextMinHeight ?? 100);
    const max = Number(root.dataset.richTextMaxHeight ?? 800);
    const minHeight = Number.isFinite(min) && min > 0 ? min : 100;
    const maxHeight = Number.isFinite(max) && max >= minHeight ? max : Math.max(800, minHeight);
    state.sharedHeight = Math.max(minHeight, Math.min(maxHeight, state.sharedHeight));
    root.style.setProperty('--manatos-rich-text-min-height', `${minHeight}px`);
    root.style.setProperty('--manatos-rich-text-max-height', `${maxHeight}px`);
    root.style.setProperty('--manatos-rich-text-height', `${state.sharedHeight}px`);
    if (root.hasAttribute('data-rich-text-resizable'))
      state.source.classList.toggle('is-fixed-height', root.dataset.richTextResizable === 'false');

    if (!available.has(state.mode)) setMode(root, available.values().next().value);
  };

  const onModeClick = (root, event) => {
    const button =
      event.target instanceof Element ? event.target.closest('[data-rich-text-mode]') : null;
    if (!(button instanceof HTMLButtonElement) || !root.contains(button)) return;
    const mode = button.dataset.richTextMode;
    if (!['visual', 'source', 'preview'].includes(mode)) return;
    const state = states.get(root);
    if (!state?.availableModes?.has(mode)) return;
    setMode(root, mode);
  };

  const onSourceInput = (root, event) => {
    if (event.target !== states.get(root)?.source) return;
    const state = states.get(root);
    if (!state) return;
    if (state.mode === 'preview') {
      state.preview.innerHTML = safeMarkdownPreview(state.source.value);
      state.previewReadyValue = state.source.value;
    }
    // A Markdown edit invalidates the hidden Visual document until next activation.
    if (state.mode === 'source' && state.visualReadyValue !== state.source.value) {
      state.visualReadyValue = null;
    }
  };

  const initializeRichTextRoot = (root) => {
    if (!(root instanceof HTMLElement) || states.has(root)) return;
    const source = root.querySelector('[data-rich-text-source]');
    const visual = root.querySelector('[data-rich-text-visual]');
    const preview = root.querySelector('[data-rich-text-preview]');
    const status = root.querySelector('[data-rich-text-engine-status]');
    if (
      !(source instanceof HTMLTextAreaElement) ||
      !(visual instanceof HTMLElement) ||
      !(preview instanceof HTMLElement) ||
      !(status instanceof HTMLElement)
    )
      return;
    const availableModes = availableModesFor(root);
    const requestedInitialMode =
      root.dataset.richTextInitialMode || availableModes.values().next().value;
    const initialMode = requestedInitialMode === 'markdown' ? 'source' : requestedInitialMode;
    const requestedHeight = Number(root.dataset.richTextInitialHeight ?? 160);
    const initialHeight =
      Number.isFinite(requestedHeight) && requestedHeight > 0 ? requestedHeight : 160;

    states.set(root, {
      source,
      visual,
      preview,
      status,
      crepe: null,
      createPromise: null,
      cleanupPromise: null,
      editorGeneration: 0,
      visualReadyValue: null,
      visualReadyReadOnly: null,
      pendingValue: null,
      pendingReadOnly: null,
      previewReadyValue: null,
      disposed: false,
      mode: availableModes.has(initialMode) ? initialMode : availableModes.values().next().value,
      availableModes,
      syncing: false,
      resizeObserver: null,
      sharedHeight: initialHeight,
      onClick: (event) => onModeClick(root, event),
      onInput: (event) => onSourceInput(root, event),
    });
    const state = states.get(root);
    if (state) {
      root.addEventListener('click', state.onClick);
      root.addEventListener('input', state.onInput);
      syncPolicy(root, state);
      rememberSharedHeight(root, state);
      setMode(root, state.mode);
    }
  };

  // Only the owning Field may mount or dispose its editor.
  const mountRichTextRoot = (root) => {
    if (!(root instanceof HTMLElement) || !root.matches('[data-rich-text-field]')) return false;
    initializeRichTextRoot(root);
    return states.has(root);
  };

  const syncRichTextRoot = (root) => {
    const state = states.get(root);
    if (!state || state.disposed) return false;
    syncPolicy(root, state);
    if (state.mode === 'preview' && state.previewReadyValue !== state.source.value) {
      state.preview.innerHTML = safeMarkdownPreview(state.source.value);
      state.previewReadyValue = state.source.value;
    }
    if (state.mode === 'visual') void createVisualEditor(root, state);
    return true;
  };

  const disposeRichTextRoot = (root) => {
    const state = states.get(root);
    if (!state) return;
    states.delete(root);
    state.disposed = true;
    root.removeEventListener('click', state.onClick);
    root.removeEventListener('input', state.onInput);
    state.resizeObserver?.disconnect();
    destroyVisualEditor(state);
  };

  const readyState = (root) => {
    const state = states.get(root);
    if (
      !root.isConnected ||
      !state ||
      state.disposed ||
      (state.mode === 'visual' && (state.createPromise || (!state.source.readOnly && !state.crepe)))
    )
      throw new Error('Rich text recovery owner unavailable');
    return state;
  };

  const flush = (root) => {
    const state = readyState(root);
    if (state.mode !== 'visual' || state.source.readOnly) return;
    // The IME's private visual buffer may precede the editor document.
    if (state.editorView.composing) throw new Error('Visual composition in progress');
    synchronizeMarkdown(state, state.crepe.getMarkdown());
  };

  const capture = (root, includeFocus) => {
    const state = readyState(root);
    const { mode, sharedHeight: height, source, visual, preview } = state;
    const owner = mode === 'preview' ? preview : mode === 'visual' ? visual : source;
    const result = { mode, height, scroll: owner.scrollTop };
    if (mode === 'visual' && state.crepe) {
      if (state.editorView.composing || state.renderedMarkdown !== state.crepe.getMarkdown())
        throw new Error('Unsynchronized visual editor');
      if (includeFocus && state.editorView.hasFocus()) {
        const { type, anchor, head } = state.editorView.state.selection.toJSON();
        if (!['text', 'node', 'all'].includes(type))
          throw new Error('Unsupported editor selection');
        result.selection = { type, anchor, head };
      }
    }
    return result;
  };

  const restore = async (root, expected, current) => {
    const state = states.get(root);
    const { mode, height, scroll, selection } = expected;
    if (
      !current() ||
      !root.isConnected ||
      !state ||
      state.disposed ||
      !state.availableModes.has(mode) ||
      !Number.isFinite(height) ||
      height <= 0 ||
      !Number.isFinite(scroll) ||
      scroll < 0 ||
      (root.dataset.richTextResizable === 'false' && height !== state.sharedHeight)
    )
      throw new Error('Rich text recovery presentation changed');
    state.sharedHeight = height;
    state.source.style.removeProperty('height');
    syncPolicy(root, state);
    if (state.sharedHeight !== height) throw new Error('Rich text height unavailable');
    setMode(root, mode);
    if (mode === 'visual') await state.createPromise;
    if (!current() || readyState(root) !== state || state.mode !== mode)
      throw new Error('Rich text recovery interrupted');
    if (selection) {
      const view = state.editorView;
      if (mode !== 'visual' || !view || !['text', 'node', 'all'].includes(selection.type))
        throw new Error('Rich text selection unavailable');
      const target = state.Selection.fromJSON(view.state.doc, selection);
      view.dispatch(view.state.tr.setSelection(target));
      view.focus();
    }
    const owner =
      mode === 'preview' ? state.preview : mode === 'visual' ? state.visual : state.source;
    owner.scrollTop = scroll;
  };

  window.ManatOS ??= {};
  window.ManatOS.richText = {
    mount: mountRichTextRoot,
    sync: syncRichTextRoot,
    dispose: disposeRichTextRoot,
    flush,
    capture,
    restore,
  };
})();
