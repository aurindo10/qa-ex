const STATE_KEY = 'qaScenarioState';
const CAPTURE_TIMEOUT_MS = 20000;
const pendingCaptures = new Map();
const CONNECTION_ERROR_REGEX = /(Receiving end does not exist|Could not establish connection)/i;

const runtimeUrl = (typeof globalThis !== 'undefined' && globalThis.URL && typeof globalThis.URL.createObjectURL === 'function')
  ? globalThis.URL
  : URL;

const SCENARIO_JSON_PREFIX = 'cenario';

function sanitizeFolderName(name) {
  return name
    .trim()
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, '-');
}

function getScenarioState() {
  return new Promise((resolve) => {
    chrome.storage.local.get([STATE_KEY], (result) => {
      resolve(result[STATE_KEY] || null);
    });
  });
}

function setScenarioState(state) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [STATE_KEY]: state }, () => resolve(state));
  });
}

function clearScenarioState() {
  return new Promise((resolve) => {
    chrome.storage.local.remove([STATE_KEY], () => resolve());
  });
}

function getActiveTab() {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!tabs.length) {
        reject(new Error('Nenhuma aba ativa encontrada.'));
        return;
      }
      resolve(tabs[0]);
    });
  });
}

function sendMessageToTab(tabId, payload) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, payload, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

function injectContentScript(tabId) {
  return new Promise((resolve, reject) => {
    chrome.scripting.executeScript(
      {
        target: { tabId },
        files: ['content.js']
      },
      () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(true);
      }
    );
  });
}

async function sendMessageToTabWithRetry(tabId, payload) {
  try {
    return await sendMessageToTab(tabId, payload);
  } catch (error) {
    if (!CONNECTION_ERROR_REGEX.test(error.message)) {
      throw error;
    }
    await injectContentScript(tabId);
    return sendMessageToTab(tabId, payload);
  }
}

function ensureCapturableTab(tab) {
  const url = tab?.url || '';
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('Abra o dashboard em uma página HTTPS ou HTTP para capturar.');
  }
}

function waitForCaptureResult(requestId) {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      pendingCaptures.delete(requestId);
      reject(new Error('Captura demorou demais. Tente novamente.'));
    }, CAPTURE_TIMEOUT_MS);

    pendingCaptures.set(requestId, (result) => {
      clearTimeout(timeoutId);
      pendingCaptures.delete(requestId);
      resolve(result);
    });
  });
}

function downloadDataUrl(dataUrl, filename) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download({ url: dataUrl, filename, saveAs: false, conflictAction: 'overwrite' }, (downloadId) => {
      if (chrome.runtime.lastError || !downloadId) {
        reject(new Error(chrome.runtime.lastError?.message || 'Falha ao iniciar download.'));
        return;
      }
      resolve(downloadId);
    });
  });
}

function createDownloadUrl(blob, mimeType) {
  return new Promise((resolve, reject) => {
    try {
      if (runtimeUrl && typeof runtimeUrl.createObjectURL === 'function') {
        const objectUrl = runtimeUrl.createObjectURL(blob);
        resolve({ url: objectUrl, revoke: () => runtimeUrl.revokeObjectURL(objectUrl) });
        return;
      }
      if (typeof blob.text === 'function') {
        blob
          .text()
          .then((text) => {
            const base64 = btoa(unescape(encodeURIComponent(text)));
            resolve({ url: `data:${mimeType};base64,${base64}`, revoke: () => {} });
          })
          .catch(reject);
        return;
      }
      reject(new Error('URL.createObjectURL não está disponível neste ambiente.'));
    } catch (error) {
      reject(error);
    }
  });
}

function downloadBlob(content, filename, mimeType = 'text/html') {
  return new Promise((resolve, reject) => {
    try {
      const blob = new Blob([content], { type: mimeType });
      createDownloadUrl(blob, mimeType)
        .then(({ url, revoke }) => {
          chrome.downloads.download({ url, filename, saveAs: false, conflictAction: 'overwrite' }, (downloadId) => {
            revoke();
            if (chrome.runtime.lastError || !downloadId) {
              reject(new Error(chrome.runtime.lastError?.message || 'Falha ao baixar arquivo de resumo.'));
              return;
            }
            resolve(downloadId);
          });
        })
        .catch(reject);
    } catch (error) {
      reject(error);
    }
  });
}

function escapeHtml(value) {
  return (value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildStepSection(step) {
  const stepId = String(step.number).padStart(2, '0');
  const date = new Date(step.timestamp).toLocaleString();
  return `
    <section class="step">
      <h2>Passo ${stepId}</h2>
      <p><strong>Data:</strong> ${escapeHtml(date)}</p>
      <p><strong>URL:</strong> ${escapeHtml(step.pageUrl)}</p>
      <p><strong>Anotação:</strong> ${escapeHtml(step.note)}</p>
      <figure>
        <img src="${escapeHtml(step.fileName)}" alt="Passo ${stepId}" />
        <figcaption>Screenshot ${step.fileName}</figcaption>
      </figure>
    </section>`;
}

function buildWordHtml(state) {
  const header = `
    <section>
      <h1>Cenário: ${escapeHtml(state.name)}</h1>
      <p><strong>Início:</strong> ${escapeHtml(new Date(state.startedAt).toLocaleString())}</p>
      <p><strong>Total de passos:</strong> ${state.steps.length}</p>
    </section>`;
  const steps = state.steps.map(buildStepSection).join('\n');
  return `<!DOCTYPE html>
  <html lang="pt-BR">
    <head>
      <meta charset="UTF-8" />
      <title>Relatório ${escapeHtml(state.name)}</title>
      <style>
        body { font-family: 'Segoe UI', Tahoma, sans-serif; color: #0f172a; }
        section { margin-bottom: 24px; }
        h1 { border-bottom: 2px solid #475569; padding-bottom: 8px; }
        h2 { margin-bottom: 6px; }
        figure { margin: 8px 0 0; }
        img { max-width: 100%; border: 1px solid #cbd5f5; }
        figcaption { font-size: 12px; color: #475569; }
      </style>
    </head>
    <body>
      ${header}
      ${steps}
    </body>
  </html>`;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPathRegex(path) {
  const parts = path.split('/').map((part) => escapeRegex(part));
  return `.*${parts.join('(?:/|\\\\)')}$`;
}

function removeDownloadedFile(path) {
  return new Promise((resolve) => {
    const filenameRegex = buildPathRegex(path);
    chrome.downloads.search({ filenameRegex }, (items) => {
      if (chrome.runtime.lastError || !items?.length) {
        resolve();
        return;
      }
      const removals = items.map((item) => new Promise((res) => {
        chrome.downloads.removeFile(item.id, () => {
          chrome.downloads.erase({ id: item.id }, () => res());
        });
      }));
      Promise.all(removals).then(() => resolve()).catch(() => resolve());
    });
  });
}

function buildScenarioJson(state) {
  return JSON.stringify(
    {
      name: state.name,
      folderName: state.folderName,
      startedAt: state.startedAt,
      nextStepNumber: state.nextStepNumber,
      steps: state.steps
    },
    null,
    2
  );
}

async function persistScenarioJson(state) {
  if (!state?.folderName) {
    return;
  }
  const fileName = `${state.folderName}/${SCENARIO_JSON_PREFIX}-${state.folderName}.json`;
  await removeDownloadedFile(fileName);
  const jsonContent = buildScenarioJson(state);
  await downloadBlob(jsonContent, fileName, 'application/json');
}

function deleteScenarioFiles(folderName) {
  return new Promise((resolve, reject) => {
    if (!folderName) {
      resolve();
      return;
    }

    const filenameRegex = `.*${escapeRegex(folderName)}(?:/|\\).*$`;
    chrome.downloads.search({ filenameRegex }, (items) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      const removals = items.map((item) => new Promise((res) => {
        chrome.downloads.removeFile(item.id, () => {
          // Ignoramos erros de remoção (arquivo pode já ter sido apagado manualmente)
          res();
        });
      }));

      Promise.all(removals).then(resolve).catch(() => resolve());
    });
  });
}

async function handleStartScenario(name) {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error('Informe um nome para o cenário.');
  }
  const folderName = sanitizeFolderName(trimmed);
  const state = {
    name: trimmed,
    folderName,
    startedAt: Date.now(),
    nextStepNumber: 1,
    steps: []
  };
  await setScenarioState(state);
  await persistScenarioJson(state);
  return state;
}

async function handleCaptureStep(note) {
  const state = await getScenarioState();
  if (!state) {
    throw new Error('Crie um cenário antes de capturar.');
  }

  const tab = await getActiveTab();
  const requestId = crypto.randomUUID();
  ensureCapturableTab(tab);

  const capturePromise = waitForCaptureResult(requestId);
  await sendMessageToTabWithRetry(tab.id, { type: 'perform-full-capture', requestId });
  const capture = await capturePromise;
  if (capture.error) {
    throw new Error(capture.error);
  }

  const stepNumber = state.nextStepNumber;
  const padded = String(stepNumber).padStart(2, '0');
  const fileName = `${state.folderName}/step-${padded}.png`;
  await downloadDataUrl(capture.dataUrl, fileName);

  const step = {
    number: stepNumber,
    note: note?.trim() || 'Sem anotação',
    timestamp: Date.now(),
    fileName: `step-${padded}.png`,
    pageUrl: capture.pageUrl,
    pageTitle: capture.pageTitle
  };

  state.steps.push(step);
  state.nextStepNumber += 1;
  await setScenarioState(state);
  await persistScenarioJson(state);

  return { step, state };
}

async function handleSummaryExport() {
  const state = await getScenarioState();
  if (!state || !state.steps.length) {
    throw new Error('Nenhum passo registrado para exportar.');
  }
  const htmlContent = buildWordHtml(state);
  const summaryName = `${state.folderName}/relatorio-${state.folderName}.doc`;
  await downloadBlob(htmlContent, summaryName, 'text/html');
  return { exported: true };
}

async function handleResetScenario() {
  const state = await getScenarioState();
  if (state?.folderName) {
    try {
      await deleteScenarioFiles(state.folderName);
    } catch (error) {
      console.warn('Falha ao remover arquivos existentes:', error);
    }
  }
  await clearScenarioState();
  return { cleared: true };
}

function normalizeImportedSteps(rawSteps) {
  if (!Array.isArray(rawSteps)) {
    return [];
  }
  let maxNumber = 0;
  const normalized = rawSteps.map((step, index) => {
    const number = Number.isFinite(step?.number) && step.number > 0 ? step.number : index + 1;
    if (number > maxNumber) {
      maxNumber = number;
    }
    return {
      number,
      note: typeof step?.note === 'string' && step.note.trim() ? step.note.trim() : 'Sem anotação',
      timestamp: Number.isFinite(step?.timestamp) ? step.timestamp : Date.now(),
      fileName: typeof step?.fileName === 'string' && step.fileName.trim() ? step.fileName.trim() : `step-${String(number).padStart(2, '0')}.png`,
      pageUrl: typeof step?.pageUrl === 'string' ? step.pageUrl : '',
      pageTitle: typeof step?.pageTitle === 'string' ? step.pageTitle : ''
    };
  });
  return { normalized, maxNumber };
}

async function handleImportScenario(rawJson) {
  if (!rawJson || typeof rawJson !== 'string') {
    throw new Error('Selecione um arquivo JSON válido.');
  }
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    throw new Error('Não foi possível ler o JSON informado.');
  }

  const candidateName = typeof parsed?.name === 'string' ? parsed.name.trim() : '';
  const candidateFolder = typeof parsed?.folderName === 'string' ? parsed.folderName.trim() : candidateName;
  const sanitizedFolder = sanitizeFolderName(candidateFolder || candidateName);
  if (!sanitizedFolder) {
    throw new Error('O JSON não possui um nome/pasta válido.');
  }

  const { normalized, maxNumber } = normalizeImportedSteps(parsed?.steps || []);
  const state = {
    name: candidateName || sanitizedFolder,
    folderName: sanitizedFolder,
    startedAt: Number.isFinite(parsed?.startedAt) ? parsed.startedAt : Date.now(),
    nextStepNumber: (maxNumber || normalized.length) + 1,
    steps: normalized
  };

  await setScenarioState(state);
  return state;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const asyncWrapper = (handler) => {
    handler().then(sendResponse).catch((error) => sendResponse({ error: error.message }));
  };

  if (message?.type === 'capture-visible') {
    const windowId = sender?.tab?.windowId;
    if (windowId === undefined) {
      sendResponse({ error: 'Janela não encontrada para captura.' });
      return;
    }
    chrome.tabs.captureVisibleTab(windowId, { format: 'png' }, (dataUrl) => {
      if (chrome.runtime.lastError || !dataUrl) {
        sendResponse({ error: chrome.runtime.lastError?.message || 'Falha ao capturar janela.' });
        return;
      }
      sendResponse({ dataUrl });
    });
    return true;
  }

  if (message?.type === 'full-capture-result') {
    const resolver = pendingCaptures.get(message.requestId);
    if (resolver) {
      resolver(message);
    }
    sendResponse({ ok: true });
    return;
  }

  if (message?.type === 'start-scenario') {
    asyncWrapper(() => handleStartScenario(message.name));
    return true;
  }

  if (message?.type === 'capture-step') {
    asyncWrapper(() => handleCaptureStep(message.note));
    return true;
  }

  if (message?.type === 'import-scenario') {
    asyncWrapper(() => handleImportScenario(message.json));
    return true;
  }

  if (message?.type === 'toggle-panel') {
    asyncWrapper(async () => {
      const tab = await getActiveTab();
      ensureCapturableTab(tab);
      await sendMessageToTabWithRetry(tab.id, { type: 'toggle-floating-panel' });
      return { toggled: true };
    });
    return true;
  }

  if (message?.type === 'reset-scenario') {
    asyncWrapper(() => handleResetScenario());
    return true;
  }

  if (message?.type === 'get-scenario-state') {
    asyncWrapper(async () => ({ state: await getScenarioState() }));
    return true;
  }

  if (message?.type === 'export-summary') {
    asyncWrapper(() => handleSummaryExport());
    return true;
  }

  return false;
});
