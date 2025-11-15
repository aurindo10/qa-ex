const scenarioInput = document.getElementById('scenario-input');
const saveScenarioBtn = document.getElementById('save-scenario');
const noteInput = document.getElementById('note-input');
const captureBtn = document.getElementById('capture-step');
const exportBtn = document.getElementById('export-summary');
const resetBtn = document.getElementById('reset-scenario');
const stepsCount = document.getElementById('steps-count');
const stepsList = document.getElementById('steps-list');
const statusLabel = document.getElementById('status');
const scenarioHint = document.getElementById('scenario-hint');
const togglePanelBtn = document.getElementById('toggle-panel');
const importScenarioBtn = document.getElementById('import-scenario');
const importInput = document.getElementById('import-input');

const HANDLE_DB_NAME = 'qaStoryHandleDb';
const HANDLE_STORE = 'handles';
const HANDLE_KEY = 'scenario-json';
let scenarioFileHandle = null;
let handleDbPromise = null;
const syncInput = document.getElementById('sync-input');

let currentState = null;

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

loadScenarioHandle().catch(() => {
  scenarioFileHandle = null;
});

function setStatus(message, isError = false) {
  statusLabel.textContent = message || '';
  statusLabel.style.color = isError ? '#f87171' : '#fbbf24';
}

function updateUI() {
  if (currentState) {
    scenarioInput.value = currentState.name;
    stepsCount.textContent = `${currentState.steps.length} passo(s)`;
    scenarioHint.textContent = `Arquivos serão salvos em: ${currentState.folderName}/`;
    exportBtn.disabled = currentState.steps.length === 0;
    resetBtn.disabled = false;
  } else {
    stepsCount.textContent = 'Nenhum passo capturado.';
    scenarioHint.textContent = 'Defina o nome da pasta antes de capturar.';
    exportBtn.disabled = true;
    resetBtn.disabled = true;
  }

  stepsList.innerHTML = '';
  (currentState?.steps || []).slice().reverse().forEach((step) => {
    const li = document.createElement('li');
    li.textContent = `#${String(step.number).padStart(2, '0')} · ${step.note}`;
    stepsList.appendChild(li);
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
  return new Promise((resolve) => {
    const cleanup = () => {
      inputElement.removeEventListener('change', onChange);
      inputElement.removeEventListener('cancel', onCancel);
    };
    const onChange = (event) => {
      cleanup();
      resolve({ file: event.target.files?.[0] || null, handle: null });
      inputElement.value = '';
    };
    const onCancel = () => {
      cleanup();
      resolve({ file: null, handle: null });
      inputElement.value = '';
    };
    inputElement.addEventListener('change', onChange, { once: true });
    inputElement.addEventListener('cancel', onCancel, { once: true });
    inputElement.value = '';
    inputElement.click();
  });
}


async function sendMessage(type, payload = {}) {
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

async function refreshState() {
  try {
    const response = await sendMessage('get-scenario-state');
    currentState = response.state || null;
    updateUI();
  } catch (error) {
    setStatus(error.message, true);
  }
}

saveScenarioBtn.addEventListener('click', async () => {
  const name = scenarioInput.value.trim();
  if (!name) {
    setStatus('Informe um nome válido.', true);
    return;
  }
  saveScenarioBtn.disabled = true;
  setStatus('Salvando cenário...');
  try {
    const response = await sendMessage('start-scenario', { name });
    currentState = response;
    noteInput.value = '';
    setStatus('Cenário pronto para capturas.');
    updateUI();
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    saveScenarioBtn.disabled = false;
  }
});

captureBtn.addEventListener('click', async () => {
  if (!currentState) {
    setStatus('Crie um cenário primeiro.', true);
    return;
  }
  captureBtn.disabled = true;
  setStatus('Sincronizando JSON do cenário...');
  try {
    const pendingNote = noteInput.value;
    await syncStateFromStoredHandle();
    noteInput.value = pendingNote;
    setStatus('Capturando página completa...');
    const note = noteInput.value;
    const response = await sendMessage('capture-step', { note });
    currentState = response.state;
    noteInput.value = '';
    setStatus(`Passo #${String(response.step.number).padStart(2, '0')} salvo.`);
    updateUI();
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    captureBtn.disabled = false;
  }
});

exportBtn.addEventListener('click', async () => {
  if (!currentState || currentState.steps.length === 0) {
    setStatus('Nenhum passo para exportar.', true);
    return;
  }
  exportBtn.disabled = true;
  setStatus('Gerando resumo...');
  try {
    await sendMessage('export-summary');
    setStatus('Resumo salvo na pasta do cenário.');
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    exportBtn.disabled = false;
  }
});

resetBtn.addEventListener('click', async () => {
  if (!currentState) {
    return;
  }
  if (!confirm('Deseja mesmo limpar o cenário atual?')) {
    return;
  }
  resetBtn.disabled = true;
  setStatus('Limpando cenário...');
  try {
    await sendMessage('reset-scenario');
    currentState = null;
    noteInput.value = '';
    await saveScenarioHandle(null);
    setStatus('Cenário apagado.');
    updateUI();
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    resetBtn.disabled = false;
  }
});

togglePanelBtn.addEventListener('click', async () => {
  togglePanelBtn.disabled = true;
  setStatus('Abrindo painel flutuante...');
  try {
    await sendMessage('toggle-panel');
    setStatus('Painel flutuante alternado.');
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    togglePanelBtn.disabled = false;
  }
});

importScenarioBtn.addEventListener('click', async () => {
  try {
    const { file, handle } = await chooseJsonFile(importInput);
    if (!file) {
      return;
    }
    setStatus(`Importando ${file.name}...`);
    const json = await readFileAsText(file);
    const response = await sendMessage('import-scenario', { json });
    currentState = response;
    noteInput.value = '';
    scenarioInput.value = currentState.name;
    if (handle) {
      const granted = await ensureHandlePermission(handle);
      if (granted) {
        await saveScenarioHandle(handle);
        setStatus('Cenário importado e sincronização automática ativada.');
      } else {
        await saveScenarioHandle(null);
        setStatus('Importado, mas sem permissão de leitura. Reimporte e conceda acesso.');
      }
    } else {
      await saveScenarioHandle(null);
      setStatus('Cenário importado. Para sincronização automática use um navegador compatível com o seletor de arquivos nativo.');
    }
    updateUI();
  } catch (error) {
    setStatus(error.message, true);
  }
});

refreshState();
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
    throw new Error('Nenhum arquivo JSON vinculado. Use "Importar JSON" para selecionar o cenario.');
  }
  const granted = await ensureHandlePermission(handle);
  if (!granted) {
    throw new Error('Permissão negada para ler o JSON. Reimporte e conceda acesso.');
  }
  const file = await handle.getFile();
  const json = await readFileAsText(file);
  const response = await sendMessage('import-scenario', { json });
  currentState = response;
  updateUI();
}
