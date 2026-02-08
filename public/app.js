const state = {
  rows: [],
  filteredRows: [],
  selected: new Set(),
  eventsOnly: true,
  search: '',
  hiddenFilter: 'all',
  droppedFilter: 'all',
  tagsFilter: '',
  busy: false,
};

const els = {
  tableBody: document.getElementById('table-body'),
  status: document.getElementById('status'),
  searchInput: document.getElementById('search-input'),
  filterHidden: document.getElementById('filter-hidden'),
  filterDropped: document.getElementById('filter-dropped'),
  filterTags: document.getElementById('filter-tags'),
  eventsOnly: document.getElementById('events-only'),
  selectAll: document.getElementById('select-all'),
  selectionCount: document.getElementById('selection-count'),
  refreshBtn: document.getElementById('refresh-btn'),
  applyOpsBtn: document.getElementById('apply-ops'),
  createBackupBtn: document.getElementById('create-backup'),
  backupList: document.getElementById('backup-list'),
  addTagsEnabled: document.getElementById('op-add-tags-enabled'),
  addTags: document.getElementById('op-add-tags'),
  removeTagsEnabled: document.getElementById('op-remove-tags-enabled'),
  removeTags: document.getElementById('op-remove-tags'),
  hiddenEnabled: document.getElementById('op-hidden-enabled'),
  hidden: document.getElementById('op-hidden'),
  droppedEnabled: document.getElementById('op-dropped-enabled'),
  dropped: document.getElementById('op-dropped'),
  descriptionEnabled: document.getElementById('op-description-enabled'),
  description: document.getElementById('op-description'),
  deleteEnabled: document.getElementById('op-delete-enabled'),
};

bindEvents();
initialize();

async function initialize() {
  await refreshAll();
}

function bindEvents() {
  els.searchInput.addEventListener('input', () => {
    state.search = els.searchInput.value.trim().toLowerCase();
    applyFilters();
    renderTable();
  });

  els.filterHidden.addEventListener('change', () => {
    state.hiddenFilter = els.filterHidden.value;
    applyFilters();
    renderTable();
  });

  els.filterDropped.addEventListener('change', () => {
    state.droppedFilter = els.filterDropped.value;
    applyFilters();
    renderTable();
  });

  els.filterTags.addEventListener('input', () => {
    state.tagsFilter = els.filterTags.value;
    applyFilters();
    renderTable();
  });

  els.eventsOnly.addEventListener('change', async () => {
    state.eventsOnly = Boolean(els.eventsOnly.checked);
    await loadSchemas();
  });

  els.selectAll.addEventListener('change', () => {
    const checked = els.selectAll.checked;
    for (const row of state.filteredRows) {
      if (checked) {
        state.selected.add(row.id);
      } else {
        state.selected.delete(row.id);
      }
    }
    renderTable();
    renderSelectionCount();
  });

  els.refreshBtn.addEventListener('click', refreshAll);
  els.applyOpsBtn.addEventListener('click', applyOperations);
  els.createBackupBtn.addEventListener('click', createBackupNow);
}

async function refreshAll() {
  await Promise.all([loadSchemas(), loadBackups()]);
}

async function loadSchemas() {
  setBusy(true);
  setStatus('Loading schemas...');

  try {
    const response = await fetchJson(`/api/schemas?eventsOnly=${state.eventsOnly ? 'true' : 'false'}`);
    state.rows = Array.isArray(response.rows) ? response.rows : [];
    applyFilters();
    removeStaleSelections();
    renderTable();
    renderSelectionCount();
    setStatus(`Loaded ${response.totalRows} rows (${response.totalSchemas} total schemas in project).`);
  } catch (error) {
    setStatus(`Failed to load schemas: ${error.message}`, true);
  } finally {
    setBusy(false);
  }
}

async function loadBackups() {
  try {
    const response = await fetchJson('/api/backups');
    renderBackups(Array.isArray(response.backups) ? response.backups : []);
  } catch (error) {
    setStatus(`Failed to load backups: ${error.message}`, true);
  }
}

function applyFilters() {
  const requiredTags = splitTags(state.tagsFilter).map((tag) => tag.toLowerCase());

  state.filteredRows = state.rows.filter((row) => {
    if (state.search && !row.searchText.includes(state.search)) {
      return false;
    }

    if (state.hiddenFilter === 'hidden' && !row.hidden) {
      return false;
    }

    if (state.hiddenFilter === 'visible' && row.hidden) {
      return false;
    }

    if (state.droppedFilter === 'dropped' && !row.dropped) {
      return false;
    }

    if (state.droppedFilter === 'not_dropped' && row.dropped) {
      return false;
    }

    if (requiredTags.length > 0) {
      const rowTags = Array.isArray(row.tags) ? row.tags.map((tag) => String(tag).toLowerCase()) : [];
      for (const tag of requiredTags) {
        if (!rowTags.includes(tag)) {
          return false;
        }
      }
    }

    return true;
  });
}

function renderTable() {
  const rows = state.filteredRows;
  els.tableBody.innerHTML = rows
    .map((row) => {
      const checked = state.selected.has(row.id) ? 'checked' : '';
      return `
        <tr>
          <td><input type="checkbox" data-id="${escapeHtml(row.id)}" ${checked} /></td>
          <td>${escapeHtml(row.schemaName)}</td>
          <td>${escapeHtml(row.displayName || '')}</td>
          <td>${escapeHtml(row.description || '')}</td>
          <td>${renderTags(row.tags)}</td>
          <td><span class="badge ${row.hidden}">${row.hidden ? 'Yes' : 'No'}</span></td>
          <td><span class="badge ${row.dropped}">${row.dropped ? 'Yes' : 'No'}</span></td>
          <td>${row.propertyCount}</td>
          <td><button class="btn btn-small" data-edit-id="${escapeHtml(row.id)}">Edit</button></td>
        </tr>
      `;
    })
    .join('');

  for (const checkbox of els.tableBody.querySelectorAll('input[type="checkbox"][data-id]')) {
    checkbox.addEventListener('change', (event) => {
      const id = event.target.getAttribute('data-id');
      if (!id) return;

      if (event.target.checked) {
        state.selected.add(id);
      } else {
        state.selected.delete(id);
      }

      renderSelectionCount();
      updateSelectAllState();
    });
  }

  for (const button of els.tableBody.querySelectorAll('button[data-edit-id]')) {
    button.addEventListener('click', async () => {
      const id = button.getAttribute('data-edit-id');
      if (!id) return;
      await editRow(id);
    });
  }

  updateSelectAllState();
}

function renderTags(tags) {
  if (!Array.isArray(tags) || tags.length === 0) {
    return '<span class="small">-</span>';
  }

  return `<div class="tags">${tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>`;
}

function renderSelectionCount() {
  const count = state.selected.size;
  els.selectionCount.textContent = `${count} selected`;
}

function updateSelectAllState() {
  const rows = state.filteredRows;
  if (rows.length === 0) {
    els.selectAll.checked = false;
    els.selectAll.indeterminate = false;
    return;
  }

  let selectedVisible = 0;
  for (const row of rows) {
    if (state.selected.has(row.id)) {
      selectedVisible += 1;
    }
  }

  els.selectAll.checked = selectedVisible === rows.length;
  els.selectAll.indeterminate = selectedVisible > 0 && selectedVisible < rows.length;
}

function removeStaleSelections() {
  const available = new Set(state.rows.map((row) => row.id));
  for (const id of state.selected) {
    if (!available.has(id)) {
      state.selected.delete(id);
    }
  }
}

function buildOperations() {
  const operations = [];

  if (els.addTagsEnabled.checked) {
    operations.push({ type: 'add_tags', tags: splitTags(els.addTags.value) });
  }

  if (els.removeTagsEnabled.checked) {
    operations.push({ type: 'remove_tags', tags: splitTags(els.removeTags.value) });
  }

  if (els.hiddenEnabled.checked) {
    operations.push({ type: 'set_hidden', value: els.hidden.value === 'true' });
  }

  if (els.droppedEnabled.checked) {
    operations.push({ type: 'set_dropped', value: els.dropped.value === 'true' });
  }

  if (els.descriptionEnabled.checked) {
    operations.push({ type: 'set_description', value: els.description.value || '' });
  }

  if (els.deleteEnabled.checked) {
    operations.push({ type: 'delete' });
  }

  return operations;
}

function operationsSummary(operations) {
  return operations
    .map((op) => {
      if (op.type === 'add_tags') return `Add tags: ${op.tags.join(', ') || '(none)'}`;
      if (op.type === 'remove_tags') return `Remove tags: ${op.tags.join(', ') || '(none)'}`;
      if (op.type === 'set_hidden') return `Set hidden: ${op.value}`;
      if (op.type === 'set_dropped') return `Set dropped: ${op.value}`;
      if (op.type === 'set_description') return `Set description`;
      if (op.type === 'set_display_name') return `Set display name`;
      if (op.type === 'delete') return 'Delete selected schemas';
      return op.type;
    })
    .join('\n');
}

async function applyOperations() {
  const operations = buildOperations();
  const selected = Array.from(state.selected);

  if (selected.length === 0) {
    setStatus('Select at least one row first.', true);
    return;
  }

  if (operations.length === 0) {
    setStatus('Select at least one operation first.', true);
    return;
  }

  const confirmed = window.confirm(
    `Apply ${operations.length} operation(s) to ${selected.length} selected schema(s)?\n\n${operationsSummary(operations)}\n\nA full backup will be created before changes.`,
  );

  if (!confirmed) {
    return;
  }

  setBusy(true);
  setStatus('Applying operations...');

  try {
    const response = await fetchJson('/api/operations', {
      method: 'POST',
      body: JSON.stringify({ selected, operations }),
      headers: { 'Content-Type': 'application/json' },
    });

    setStatus(
      `Done. Changed ${response.changedCount}, deleted ${response.deletedCount}. Backup: ${response.backup.id}`,
    );
    await refreshAll();
  } catch (error) {
    setStatus(`Failed to apply operations: ${error.message}`, true);
  } finally {
    setBusy(false);
  }
}

async function createBackupNow() {
  const confirmed = window.confirm('Create a backup snapshot of current Lexicon schemas?');
  if (!confirmed) return;

  setBusy(true);
  setStatus('Creating backup...');

  try {
    const response = await fetchJson('/api/backups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'manual-from-ui' }),
    });

    setStatus(`Backup created: ${response.id}`);
    await loadBackups();
  } catch (error) {
    setStatus(`Failed to create backup: ${error.message}`, true);
  } finally {
    setBusy(false);
  }
}

async function editRow(rowId) {
  const row = state.rows.find((candidate) => candidate.id === rowId);
  if (!row) {
    setStatus(`Could not find row ${rowId}`, true);
    return;
  }

  const nextDisplayName = window.prompt(`Edit display name for ${row.schemaName}:`, row.displayName || '');
  if (nextDisplayName === null) {
    return;
  }

  const nextDescription = window.prompt(`Edit description for ${row.schemaName}:`, row.description || '');
  if (nextDescription === null) {
    return;
  }

  const operations = [];
  if ((row.displayName || '') !== nextDisplayName.trim()) {
    operations.push({ type: 'set_display_name', value: nextDisplayName });
  }
  if ((row.description || '') !== nextDescription.trim()) {
    operations.push({ type: 'set_description', value: nextDescription });
  }

  if (operations.length === 0) {
    setStatus(`No changes for ${row.schemaName}.`);
    return;
  }

  const confirmed = window.confirm(
    `Apply edits to ${row.schemaName}?\n\nDisplay name: ${nextDisplayName || '(empty)'}\nDescription: ${nextDescription || '(empty)'}\n\nA backup will be created before the update.`,
  );
  if (!confirmed) {
    return;
  }

  setBusy(true);
  setStatus(`Updating ${row.schemaName}...`);

  try {
    await fetchJson('/api/operations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selected: [rowId], operations }),
    });
    setStatus(`Updated ${row.schemaName}.`);
    await refreshAll();
  } catch (error) {
    setStatus(`Update failed: ${error.message}`, true);
  } finally {
    setBusy(false);
  }
}

function renderBackups(backups) {
  if (!backups.length) {
    els.backupList.innerHTML = '<div class="small">No backups yet.</div>';
    return;
  }

  els.backupList.innerHTML = backups
    .map(
      (backup) => `
      <div class="backup-item">
        <div><strong>${escapeHtml(backup.id)}</strong></div>
        <div>${escapeHtml(formatDateTime(backup.createdAt))}</div>
        <div>${backup.count} schemas</div>
        <div>${escapeHtml(backup.reason || '')}</div>
        <button class="btn" data-restore-id="${escapeHtml(backup.id)}">Restore</button>
      </div>
    `,
    )
    .join('');

  for (const button of els.backupList.querySelectorAll('button[data-restore-id]')) {
    button.addEventListener('click', async () => {
      const backupId = button.getAttribute('data-restore-id');
      if (!backupId) return;

      const confirmed = window.confirm(
        `Restore backup ${backupId}?\n\nCurrent state will be overwritten. A safeguard backup is created automatically first.`,
      );
      if (!confirmed) return;

      setBusy(true);
      setStatus(`Restoring backup ${backupId}...`);

      try {
        const response = await fetchJson(`/api/backups/${encodeURIComponent(backupId)}/restore`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: true }),
        });

        setStatus(`Restore complete. Restored ${response.restoredCount} schemas.`);
        state.selected.clear();
        await refreshAll();
      } catch (error) {
        setStatus(`Restore failed: ${error.message}`, true);
      } finally {
        setBusy(false);
      }
    });
  }
}

function setBusy(busy) {
  state.busy = busy;
  const disabled = busy ? 'disabled' : '';
  const buttons = document.querySelectorAll('button');
  buttons.forEach((btn) => {
    if (disabled) {
      btn.setAttribute('disabled', 'true');
    } else {
      btn.removeAttribute('disabled');
    }
  });
}

function setStatus(message, isError = false) {
  els.status.textContent = message;
  els.status.style.color = isError ? '#9f1f1f' : '#5d6a8a';
}

function splitTags(value) {
  return String(value || '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function formatDateTime(iso) {
  if (!iso) return '-';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString();
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const text = await response.text();
  const parsed = tryParseJson(text);

  if (!response.ok) {
    const message = parsed?.error || text || `Request failed (${response.status})`;
    throw new Error(message);
  }

  return parsed || {};
}

function tryParseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
