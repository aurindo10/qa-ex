const STORAGE_KEY = 'qaScenarioState';
const PANEL_ID = '__qaStoryPanel';
const PANEL_STYLE_ID = '__qaStoryPanelStyles';
const MIN_PANEL_MARGIN = 16;
const DRAG_EVENTS = window.PointerEvent
  ? { start: 'pointerdown', move: 'pointermove', end: 'pointerup' }
  : { start: 'mousedown', move: 'mousemove', end: 'mouseup' };
const HANDLE_DB_NAME = 'qaStoryHandleDb';
const HANDLE_STORE = 'handles';
const HANDLE_KEY = 'scenario-json';

if (window.__qaStoryCaptureInjected) {
  console.debug('QA Story Capture já está ativo na página.');
} else {
  window.__qaStoryCaptureInjected = true;

  let isCapturing = false;
  let panelElement = null;
  let panelStyles = null;
  let panelVisible = false;
  let panelState = null;
  let panelPosition = null;
  const panelRefs = {};
  let dragState = null;
  let scenarioFileHandle = null;
  let handleDbPromise = null;

  loadScenarioHandle().catch(() => {
    scenarioFileHandle = null;
  });

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function sendRuntimeCommand(type, payload = {}) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type, ...payload }, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (response?.error) {
          reject(new Error(response.error));
          return;
        }
        resolve(response);
      });
    });
  }

  function openHandleDb() {
    if (!('indexedDB' in window)) {
      return Promise.resolve(null);
    }
    if (!handleDbPromise) {
      handleDbPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(HANDLE_DB_NAME, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(HANDLE_STORE)) {
            db.createObjectStore(HANDLE_STORE);
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }
    return handleDbPromise;
  }

  async function saveScenarioHandle(handle) {
    scenarioFileHandle = handle || null;
    const db = await openHandleDb();
    if (!db) {
      return;
    }
    await new Promise((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, 'readwrite');
      tx.objectStore(HANDLE_STORE).put(handle || null, HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function loadScenarioHandle() {
    const db = await openHandleDb();
    if (!db) {
      scenarioFileHandle = null;
      return;
    }
    scenarioFileHandle = await new Promise((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, 'readonly');
      const request = tx.objectStore(HANDLE_STORE).get(HANDLE_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  }

  async function ensureScenarioHandle() {
    if (scenarioFileHandle) {
      return scenarioFileHandle;
    }
    await loadScenarioHandle();
    return scenarioFileHandle;
  }

  async function ensureHandlePermission(handle) {
    if (!handle?.queryPermission || !handle?.requestPermission) {
      return false;
    }
    const status = await handle.queryPermission({ mode: 'read' });
    if (status === 'granted') {
      return true;
    }
    if (status === 'denied') {
      return false;
    }
    const requested = await handle.requestPermission({ mode: 'read' });
    return requested === 'granted';
  }

  async function syncStateFromStoredHandle() {
    const handle = await ensureScenarioHandle();
    if (!handle) {
      throw new Error('Nenhum JSON vinculado. Use "Importar JSON" para habilitar a sincronização automática.');
    }
    const granted = await ensureHandlePermission(handle);
    if (!granted) {
      throw new Error('Permissão negada ao JSON. Reimporte e conceda acesso.');
    }
    const file = await handle.getFile();
    const json = await readFileAsText(file);
    const response = await sendRuntimeCommand('import-scenario', { json });
    panelState = response;
    if (panelRefs.scenarioInput) {
      panelRefs.scenarioInput.value = panelState.name;
    }
    if (panelRefs.noteInput) {
      panelRefs.noteInput.value = '';
    }
    updatePanelUI();
  }

  function requestVisibleCapture() {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'capture-visible' }, (response) => {
        if (chrome.runtime.lastError || !response?.dataUrl) {
          reject(new Error(chrome.runtime.lastError?.message || response?.error || 'Falha ao capturar.'));
          return;
        }
        resolve(response.dataUrl);
      });
    });
  }

  function readFileAsText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Falha ao ler o arquivo selecionado.'));
      reader.readAsText(file, 'utf-8');
    });
  }

  async function chooseJsonFile(inputElement) {
    if (window.showOpenFilePicker) {
      try {
        const [handle] = await window.showOpenFilePicker({
          types: [{ description: 'Arquivos JSON', accept: { 'application/json': ['.json'] } }],
          multiple: false
        });
        const file = await handle.getFile();
        return { file, handle };
      } catch (error) {
        if (error?.name === 'AbortError') {
          return { file: null, handle: null };
        }
        throw error;
      }
    }
    if (!inputElement) {
      return { file: null, handle: null };
    }
    return new Promise((resolve) => {
      const cleanup = () => {
        inputElement.removeEventListener('change', onChange);
        inputElement.removeEventListener('cancel', onCancel);
      };
      const onChange = (event) => {
        cleanup();
        const file = event.target.files?.[0] || null;
        inputElement.value = '';
        resolve({ file, handle: null });
      };
      const onCancel = () => {
        cleanup();
        inputElement.value = '';
        resolve({ file: null, handle: null });
      };
      inputElement.addEventListener('change', onChange, { once: true });
      inputElement.addEventListener('cancel', onCancel, { once: true });
      inputElement.value = '';
      inputElement.click();
    });
  }

  function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Não foi possível montar a imagem.'));
      img.src = dataUrl;
    });
  }

  function hidePanelDuringCapture() {
    if (!panelElement || !panelVisible) {
      return () => {};
    }
    const previousVisibility = panelElement.style.visibility;
    panelElement.style.visibility = 'hidden';
    return () => {
      panelElement.style.visibility = previousVisibility;
    };
  }

  function clampPanelPosition(left, top) {
    const width = panelElement?.offsetWidth || 320;
    const height = panelElement?.offsetHeight || 420;
    const maxLeft = Math.max(MIN_PANEL_MARGIN, window.innerWidth - width - MIN_PANEL_MARGIN);
    const maxTop = Math.max(MIN_PANEL_MARGIN, window.innerHeight - height - MIN_PANEL_MARGIN);
    return {
      left: Math.min(Math.max(left, MIN_PANEL_MARGIN), maxLeft),
      top: Math.min(Math.max(top, MIN_PANEL_MARGIN), maxTop)
    };
  }

  function applyPanelPosition() {
    if (!panelElement) {
      return;
    }
    if (panelPosition) {
      const clamped = clampPanelPosition(panelPosition.left, panelPosition.top);
      panelPosition = clamped;
      panelElement.style.left = `${clamped.left}px`;
      panelElement.style.top = `${clamped.top}px`;
      panelElement.style.right = 'auto';
    } else {
      panelElement.style.top = '80px';
      panelElement.style.right = '24px';
      panelElement.style.left = 'auto';
    }
  }

  function ensurePanelWithinViewport() {
    if (!panelElement || !panelPosition) {
      return;
    }
    const clamped = clampPanelPosition(panelPosition.left, panelPosition.top);
    panelPosition = clamped;
    panelElement.style.left = `${clamped.left}px`;
    panelElement.style.top = `${clamped.top}px`;
    panelElement.style.right = 'auto';
  }

  function startPanelDrag(event) {
    if (!panelElement) {
      return;
    }
    if (event.button !== undefined && event.button !== 0) {
      return;
    }
    if (event.target.closest('.qa-panel-close')) {
      return;
    }
    event.preventDefault();
    const rect = panelElement.getBoundingClientRect();
    dragState = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top
    };
    document.addEventListener(DRAG_EVENTS.move, handlePanelDrag);
    document.addEventListener(DRAG_EVENTS.end, stopPanelDrag);
    if (event.type === 'pointerdown' && panelRefs.header?.setPointerCapture && event.pointerId !== undefined) {
      try {
        panelRefs.header.setPointerCapture(event.pointerId);
      } catch (captureError) {
        /* ignore */
      }
    }
    panelElement.classList.add('qa-dragging');
    panelElement.style.right = 'auto';
  }

  function handlePanelDrag(event) {
    if (!dragState || !panelElement) {
      return;
    }
    event.preventDefault();
    const proposedLeft = event.clientX - dragState.offsetX;
    const proposedTop = event.clientY - dragState.offsetY;
    const clamped = clampPanelPosition(proposedLeft, proposedTop);
    panelPosition = clamped;
    panelElement.style.left = `${clamped.left}px`;
    panelElement.style.top = `${clamped.top}px`;
    panelElement.style.right = 'auto';
  }

  function stopPanelDrag(event) {
    if (!dragState) {
      return;
    }
    const pointerId = dragState.pointerId;
    document.removeEventListener(DRAG_EVENTS.move, handlePanelDrag);
    document.removeEventListener(DRAG_EVENTS.end, stopPanelDrag);
    if (panelRefs.header?.releasePointerCapture && pointerId !== undefined) {
      try {
        panelRefs.header.releasePointerCapture(pointerId);
      } catch (releaseError) {
        /* ignore */
      }
    }
    panelElement.classList.remove('qa-dragging');
    dragState = null;
  }

  async function buildFullPageScreenshot() {
    const scrollElement = document.scrollingElement || document.documentElement || document.body;
    const originalScroll = {
      x: scrollElement?.scrollLeft || window.scrollX,
      y: scrollElement?.scrollTop || window.scrollY
    };
    const doc = document.documentElement;
    const body = document.body;
    const totalWidth = Math.max(
      doc?.scrollWidth || 0,
      body?.scrollWidth || 0,
      scrollElement?.scrollWidth || 0,
      doc?.clientWidth || 0,
      body?.clientWidth || 0,
      window.innerWidth
    );
    const totalHeight = Math.max(
      doc?.scrollHeight || 0,
      body?.scrollHeight || 0,
      scrollElement?.scrollHeight || 0,
      doc?.clientHeight || 0,
      body?.clientHeight || 0,
      window.innerHeight
    );
    const viewportHeight = window.innerHeight;
    const devicePixelRatio = window.devicePixelRatio || 1;

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(totalWidth * devicePixelRatio);
    canvas.height = Math.round(totalHeight * devicePixelRatio);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const maxScrollTop = Math.max(0, totalHeight - viewportHeight);
    const scrollPositions = [];
    let currentY = 0;
    while (currentY < totalHeight) {
      scrollPositions.push(Math.min(currentY, maxScrollTop));
      if (currentY >= maxScrollTop) {
        break;
      }
      currentY += viewportHeight;
    }

    const restorePanel = hidePanelDuringCapture();
    try {
      for (const position of scrollPositions) {
        if (scrollElement) {
          scrollElement.scrollTo(0, position);
        } else {
          window.scrollTo(0, position);
        }
        await wait(180);
        const dataUrl = await requestVisibleCapture();
        const img = await loadImage(dataUrl);
        const drawY = Math.round(position * devicePixelRatio);
        ctx.drawImage(img, 0, drawY, img.width, img.height);
      }
    } finally {
      if (scrollElement) {
        scrollElement.scrollTo(originalScroll.x, originalScroll.y);
      } else {
        window.scrollTo(originalScroll.x, originalScroll.y);
      }
      restorePanel();
    }

    return {
      dataUrl: canvas.toDataURL('image/png'),
      width: canvas.width,
      height: canvas.height
    };
  }

  function ensurePanelStyles() {
    if (panelStyles) {
      return;
    }
    panelStyles = document.createElement('style');
    panelStyles.id = PANEL_STYLE_ID;
    panelStyles.textContent = `
      #${PANEL_ID} {
        position: fixed;
        top: 80px;
        right: 24px;
        width: 320px;
        display: none;
        flex-direction: column;
        background: rgba(15, 23, 42, 0.98);
        border-radius: 12px;
        border: 1px solid #1e293b;
        box-shadow: 0 25px 50px rgba(15, 23, 42, 0.55);
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        z-index: 2147483647;
        max-height: 90vh;
      }
      #${PANEL_ID}.qa-visible { display: flex; }
      #${PANEL_ID} * { font-family: inherit; box-sizing: border-box; }
      #${PANEL_ID} .qa-panel-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 14px;
        border-bottom: 1px solid #1f2937;
        font-size: 14px;
        font-weight: 600;
        cursor: move;
        user-select: none;
      }
      #${PANEL_ID} .qa-panel-close {
        border: none;
        background: transparent;
        color: #94a3b8;
        font-size: 18px;
        cursor: pointer;
      }
      #${PANEL_ID} .qa-panel-close:focus-visible { outline: 2px solid #fbbf24; }
      #${PANEL_ID} .qa-panel-body {
        display: flex;
        flex-direction: column;
        gap: 12px;
        padding: 12px 14px 16px;
        overflow-y: auto;
      }
      #${PANEL_ID} label {
        font-size: 12px;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: #cbd5f5;
      }
      #${PANEL_ID} input,
      #${PANEL_ID} textarea {
        width: 100%;
        border-radius: 8px;
        border: 1px solid #334155;
        background: #0f172a;
        color: #f8fafc;
        padding: 8px;
      }
      #${PANEL_ID} textarea { resize: vertical; min-height: 60px; }
      #${PANEL_ID} button.qa-primary {
        background: #2563eb;
        border: none;
        color: #f8fafc;
        border-radius: 8px;
        padding: 8px 12px;
        cursor: pointer;
        font-weight: 600;
      }
      #${PANEL_ID} button.qa-secondary {
        background: #1f2937;
        border: 1px solid #334155;
        color: #e2e8f0;
        border-radius: 8px;
        padding: 8px 12px;
        cursor: pointer;
        font-weight: 600;
      }
      #${PANEL_ID} button.qa-danger {
        background: #dc2626;
        border: none;
        color: #fff;
        border-radius: 8px;
        padding: 8px 12px;
        cursor: pointer;
        font-weight: 600;
      }
      #${PANEL_ID} button:disabled { opacity: 0.5; cursor: not-allowed; }
      #${PANEL_ID} .qa-panel-row {
        display: flex;
        gap: 8px;
        align-items: center;
      }
      #${PANEL_ID} .qa-panel-row input { flex: 1; }
      #${PANEL_ID} .qa-status {
        font-size: 12px;
        color: #fbbf24;
        min-height: 18px;
      }
      #${PANEL_ID} .qa-status.qa-error { color: #f87171; }
      #${PANEL_ID} .qa-steps-list {
        list-style: none;
        padding: 0;
        margin: 0;
        max-height: 140px;
        overflow-y: auto;
      }
      #${PANEL_ID} .qa-steps-list li {
        padding: 6px 0;
        border-bottom: 1px solid #1e293b;
        font-size: 12px;
      }
      #${PANEL_ID} .qa-panel-actions {
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
      }
      #${PANEL_ID} .qa-panel-hint {
        font-size: 11px;
        color: #cbd5f5;
        margin: 4px 0 0;
      }
      #${PANEL_ID}.qa-dragging {
        opacity: 0.95;
        cursor: grabbing;
      }
    `;
    document.head.appendChild(panelStyles);
  }

  function createPanelElements() {
    if (panelElement) {
      return;
    }
    ensurePanelStyles();
    panelElement = document.createElement('section');
    panelElement.id = PANEL_ID;
    panelElement.innerHTML = `
      <div class="qa-panel-header">
        <span>QA Story Capture</span>
        <button type="button" class="qa-panel-close" title="Ocultar painel">&times;</button>
      </div>
      <div class="qa-panel-body">
        <div>
          <label>Nome do cenário</label>
        <div class="qa-panel-row">
          <input type="text" id="qa-panel-scenario" placeholder="Ex: dashboard-qa" />
          <button type="button" class="qa-secondary" id="qa-panel-save">Salvar</button>
        </div>
        <div class="qa-panel-row">
          <button type="button" class="qa-secondary" id="qa-panel-import">Importar JSON</button>
        </div>
        <p class="qa-panel-hint" id="qa-panel-hint">Defina o nome para começar.</p>
        <input type="file" id="qa-panel-import-input" accept="application/json" hidden />
      </div>
        <div>
          <label>Anotação</label>
          <textarea id="qa-panel-note" placeholder="Descreva o passo..."></textarea>
        </div>
        <div class="qa-panel-actions">
          <button type="button" class="qa-primary" id="qa-panel-capture">Capturar</button>
          <button type="button" class="qa-secondary" id="qa-panel-export">Exportar</button>
          <button type="button" class="qa-danger" id="qa-panel-reset">Reiniciar</button>
        </div>
        <div>
          <span id="qa-panel-steps-count">Nenhum passo.</span>
        </div>
        <ul class="qa-steps-list" id="qa-panel-steps"></ul>
        <p class="qa-status" id="qa-panel-status"></p>
      </div>
    `;
    document.body.appendChild(panelElement);

    panelRefs.scenarioInput = panelElement.querySelector('#qa-panel-scenario');
    panelRefs.saveBtn = panelElement.querySelector('#qa-panel-save');
    panelRefs.noteInput = panelElement.querySelector('#qa-panel-note');
    panelRefs.captureBtn = panelElement.querySelector('#qa-panel-capture');
    panelRefs.exportBtn = panelElement.querySelector('#qa-panel-export');
    panelRefs.resetBtn = panelElement.querySelector('#qa-panel-reset');
    panelRefs.stepsCount = panelElement.querySelector('#qa-panel-steps-count');
    panelRefs.stepsList = panelElement.querySelector('#qa-panel-steps');
    panelRefs.status = panelElement.querySelector('#qa-panel-status');
    panelRefs.hint = panelElement.querySelector('#qa-panel-hint');
    panelRefs.closeBtn = panelElement.querySelector('.qa-panel-close');
    panelRefs.header = panelElement.querySelector('.qa-panel-header');
    panelRefs.importBtn = panelElement.querySelector('#qa-panel-import');
    panelRefs.importInput = panelElement.querySelector('#qa-panel-import-input');

    panelRefs.closeBtn.addEventListener('click', () => hidePanel());
    if (panelRefs.header) {
      panelRefs.header.addEventListener(DRAG_EVENTS.start, startPanelDrag);
    }
    panelRefs.saveBtn.addEventListener('click', handlePanelSaveScenario);
    panelRefs.captureBtn.addEventListener('click', handlePanelCapture);
    panelRefs.exportBtn.addEventListener('click', handlePanelExport);
    panelRefs.resetBtn.addEventListener('click', handlePanelReset);
    panelRefs.importBtn.addEventListener('click', handlePanelImportClick);
  }

  function setPanelStatus(message, isError = false) {
    if (!panelRefs.status) {
      return;
    }
    panelRefs.status.textContent = message || '';
    panelRefs.status.classList.toggle('qa-error', Boolean(message && isError));
  }

  function updatePanelUI() {
    if (!panelElement) {
      return;
    }
    const state = panelState;
    if (state) {
      panelRefs.scenarioInput.value = state.name;
      panelRefs.hint.textContent = `Arquivos: ${state.folderName}/`;
      panelRefs.stepsCount.textContent = `${state.steps.length} passo(s)`;
      panelRefs.exportBtn.disabled = state.steps.length === 0;
      panelRefs.resetBtn.disabled = false;
      panelRefs.captureBtn.disabled = false;
    } else {
      panelRefs.hint.textContent = 'Defina o nome para começar.';
      panelRefs.stepsCount.textContent = 'Nenhum passo.';
      panelRefs.exportBtn.disabled = true;
      panelRefs.resetBtn.disabled = true;
      panelRefs.captureBtn.disabled = true;
    }

    panelRefs.stepsList.innerHTML = '';
    (state?.steps || [])
      .slice()
      .reverse()
      .forEach((step) => {
        const li = document.createElement('li');
        li.textContent = `#${String(step.number).padStart(2, '0')} · ${step.note}`;
        panelRefs.stepsList.appendChild(li);
      });
  }

  async function refreshPanelState() {
    try {
      const response = await sendRuntimeCommand('get-scenario-state');
      panelState = response.state || null;
      updatePanelUI();
    } catch (error) {
      setPanelStatus(error.message, true);
    }
  }

  async function handlePanelSaveScenario() {
    const name = panelRefs.scenarioInput.value.trim();
    if (!name) {
      setPanelStatus('Informe um nome válido.', true);
      return;
    }
    panelRefs.saveBtn.disabled = true;
    setPanelStatus('Salvando cenário...');
    try {
      const response = await sendRuntimeCommand('start-scenario', { name });
      panelState = response;
      panelRefs.noteInput.value = '';
      setPanelStatus('Cenário pronto para capturas.');
      updatePanelUI();
    } catch (error) {
      setPanelStatus(error.message, true);
    } finally {
      panelRefs.saveBtn.disabled = false;
    }
  }

  async function handlePanelCapture() {
    if (!panelState) {
      setPanelStatus('Crie um cenário primeiro.', true);
      return;
    }
    panelRefs.captureBtn.disabled = true;
    setPanelStatus('Sincronizando JSON do cenário...');
    try {
      const pendingNote = panelRefs.noteInput.value;
      await syncStateFromStoredHandle();
      panelRefs.noteInput.value = pendingNote;
      setPanelStatus('Capturando página completa...');
      const note = panelRefs.noteInput.value;
      const response = await sendRuntimeCommand('capture-step', { note });
      panelState = response.state;
      panelRefs.noteInput.value = '';
      setPanelStatus(`Passo #${String(response.step.number).padStart(2, '0')} salvo.`);
      updatePanelUI();
    } catch (error) {
      setPanelStatus(error.message, true);
    } finally {
      panelRefs.captureBtn.disabled = false;
    }
  }

  async function handlePanelExport() {
    if (!panelState || !panelState.steps.length) {
      setPanelStatus('Nenhum passo para exportar.', true);
      return;
    }
    panelRefs.exportBtn.disabled = true;
    setPanelStatus('Gerando relatório...');
    try {
      await sendRuntimeCommand('export-summary');
      setPanelStatus('Relatório salvo na pasta do cenário.');
    } catch (error) {
      setPanelStatus(error.message, true);
    } finally {
      panelRefs.exportBtn.disabled = false;
    }
  }

  async function handlePanelReset() {
    if (!panelState) {
      return;
    }
    const confirmReset = window.confirm('Apagar cenário atual e excluir screenshots?');
    if (!confirmReset) {
      return;
    }
    panelRefs.resetBtn.disabled = true;
    setPanelStatus('Limpando cenário...');
    try {
      await sendRuntimeCommand('reset-scenario');
      panelState = null;
      panelRefs.scenarioInput.value = '';
      panelRefs.noteInput.value = '';
      await saveScenarioHandle(null);
      setPanelStatus('Cenário apagado.');
      updatePanelUI();
    } catch (error) {
      setPanelStatus(error.message, true);
    } finally {
      panelRefs.resetBtn.disabled = false;
    }
  }

  async function handlePanelImportClick() {
    try {
      const { file, handle } = await chooseJsonFile(panelRefs.importInput);
      if (!file) {
        return;
      }
      setPanelStatus(`Importando ${file.name}...`);
      const json = await readFileAsText(file);
      const response = await sendRuntimeCommand('import-scenario', { json });
      panelState = response;
      panelRefs.scenarioInput.value = panelState.name;
      panelRefs.noteInput.value = '';
      if (handle) {
        const granted = await ensureHandlePermission(handle);
        if (granted) {
          await saveScenarioHandle(handle);
          setPanelStatus('Cenário importado e sincronização automática ativada.');
        } else {
          await saveScenarioHandle(null);
          setPanelStatus('Importado, mas sem permissão de leitura. Reimporte e conceda acesso.');
        }
      } else {
        await saveScenarioHandle(null);
        setPanelStatus('Cenário importado. Para sincronização automática use um navegador compatível com o seletor nativo.');
      }
      updatePanelUI();
    } catch (error) {
      setPanelStatus(error.message, true);
    }
  }

  function showPanel() {
    createPanelElements();
    panelElement.classList.add('qa-visible');
    applyPanelPosition();
    panelVisible = true;
    setPanelStatus('');
  }

  function hidePanel() {
    if (!panelElement) {
      return;
    }
    if (dragState) {
      stopPanelDrag();
    }
    panelElement.classList.remove('qa-visible');
    panelVisible = false;
  }

  async function toggleFloatingPanel() {
    if (panelVisible) {
      hidePanel();
      return;
    }
    showPanel();
    await refreshPanelState();
  }

  window.addEventListener('resize', ensurePanelWithinViewport);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && Object.prototype.hasOwnProperty.call(changes, STORAGE_KEY)) {
      panelState = changes[STORAGE_KEY].newValue || null;
      if (panelVisible) {
        updatePanelUI();
      }
    }
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === 'perform-full-capture') {
      if (isCapturing) {
        sendResponse({ error: 'Uma captura já está em andamento.' });
        return true;
      }
      isCapturing = true;
      (async () => {
        try {
          const result = await buildFullPageScreenshot();
          chrome.runtime.sendMessage({
            type: 'full-capture-result',
            requestId: message.requestId,
            dataUrl: result.dataUrl,
            width: result.width,
            height: result.height,
            pageTitle: document.title,
            pageUrl: location.href
          });
        } catch (error) {
          chrome.runtime.sendMessage({
            type: 'full-capture-result',
            requestId: message.requestId,
            error: error.message
          });
        } finally {
          isCapturing = false;
        }
      })();
      sendResponse({ started: true });
      return true;
    }

    if (message?.type === 'toggle-floating-panel') {
      (async () => {
        try {
          await toggleFloatingPanel();
          sendResponse({ ok: true });
        } catch (error) {
          sendResponse({ error: error.message });
        }
      })();
      return true;
    }
  });
}
