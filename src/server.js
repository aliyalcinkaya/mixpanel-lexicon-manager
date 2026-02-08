import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const FRONTEND_BUILD_DIR = path.join(ROOT_DIR, 'client', 'dist');
const PUBLIC_DIR = FRONTEND_BUILD_DIR;
const BACKUP_DIR = path.join(ROOT_DIR, 'backups');
const PORT = Number(process.env.PORT || 3020);
const MAX_BODY_BYTES = 1_000_000;

loadEnvFile(path.join(ROOT_DIR, '.env'));

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, now: new Date().toISOString() });
    }

    if (pathname === '/api/config' && req.method === 'GET') {
      const configCheck = getConfigCheck();
      return sendJson(res, 200, configCheck);
    }

    if (pathname === '/api/schemas' && req.method === 'GET') {
      const scope = normalizeScope(url.searchParams.get('scope'));

      if (scope === 'user_properties') {
        const payload = await listUserPropertyRows();
        return sendJson(res, 200, payload);
      }

      const payload = await listSchemas();
      const rows = toTableRows(payload.entries, { entityType: 'event' });
      return sendJson(res, 200, {
        scope,
        totalSchemas: payload.entries.length,
        totalRows: rows.length,
        rows,
      });
    }

    if (pathname === '/api/operations' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = await applyOperations(body);
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/backups' && req.method === 'GET') {
      const backups = await listBackups();
      return sendJson(res, 200, { backups });
    }

    if (pathname === '/api/backups' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const backup = await createBackup(body?.reason || 'manual');
      return sendJson(res, 201, backup);
    }

    if (pathname.startsWith('/api/backups/') && pathname.endsWith('/restore') && req.method === 'POST') {
      const parts = pathname.split('/').filter(Boolean);
      const backupId = decodeURIComponent(parts[2] || '');
      const body = await readJsonBody(req);
      if (!body?.confirm) {
        return sendJson(res, 400, { error: 'confirm must be true to restore' });
      }

      const result = await restoreBackup(backupId);
      return sendJson(res, 200, result);
    }

    if (req.method === 'GET') {
      return serveStatic(pathname, res);
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (error) {
    const statusCode = Number(error.statusCode || 500);
    sendJson(res, statusCode, {
      error: error.message || 'Unexpected server error',
      details: error.details || null,
    });
  }
});

server.listen(PORT, () => {
  console.log(`Mixpanel Lexicon Manager running at http://localhost:${PORT}`);
});

function getConfigCheck() {
  const required = [
    'MIXPANEL_PROJECT_ID',
    'MIXPANEL_SERVICE_ACCOUNT_USERNAME',
    'MIXPANEL_SERVICE_ACCOUNT_SECRET',
  ];

  const missing = required.filter((name) => !process.env[name]);
  return {
    ok: missing.length === 0,
    missing,
    apiHost: (process.env.MIXPANEL_API_HOST || 'mixpanel.com').replace(/^https?:\/\//, ''),
    projectId: process.env.MIXPANEL_PROJECT_ID || null,
  };
}

function getMixpanelConfig() {
  const { ok, missing } = getConfigCheck();
  if (!ok) {
    const err = new Error(`Missing required env vars: ${missing.join(', ')}`);
    err.statusCode = 400;
    throw err;
  }

  return {
    projectId: process.env.MIXPANEL_PROJECT_ID,
    username: process.env.MIXPANEL_SERVICE_ACCOUNT_USERNAME,
    secret: process.env.MIXPANEL_SERVICE_ACCOUNT_SECRET,
    apiHost: (process.env.MIXPANEL_API_HOST || 'mixpanel.com').replace(/^https?:\/\//, ''),
  };
}

async function mixpanelRequest(method, endpointPath, body) {
  const detailed = await mixpanelRequestDetailed(method, endpointPath, body);
  if (!detailed.ok) {
    const detailMessage = extractMixpanelErrorMessage(detailed.data || detailed.rawText);
    const err = new Error(
      detailMessage
        ? `Mixpanel request failed (${detailed.status}): ${detailMessage}`
        : `Mixpanel request failed (${detailed.status})`,
    );
    err.statusCode = 502;
    err.details = detailed.data || detailed.rawText;
    throw err;
  }
  return detailed.data ?? detailed.rawText;
}

async function mixpanelRequestDetailed(method, endpointPath, body) {
  const { username, secret, apiHost } = getMixpanelConfig();
  const auth = Buffer.from(`${username}:${secret}`).toString('base64');
  const url = `https://${apiHost}${endpointPath}`;

  const response = await fetch(url, {
    method,
    headers: {
      Accept: 'application/json',
      Authorization: `Basic ${auth}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const rawText = await response.text();
  const parsed = parseJson(rawText);

  return {
    ok: response.ok,
    status: response.status,
    data: parsed,
    rawText,
  };
}

async function listSchemas() {
  const { projectId } = getMixpanelConfig();
  const response = await mixpanelRequest('GET', `/api/app/projects/${encodeURIComponent(projectId)}/schemas`);
  const entries = extractEntries(response);
  return { response, entries };
}

async function upsertSchemas(entries, truncate = false) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return null;
  }

  const { projectId } = getMixpanelConfig();
  return mixpanelRequest('POST', `/api/app/projects/${encodeURIComponent(projectId)}/schemas`, {
    entries,
    truncate,
  });
}

async function deleteSchema(entityType, schemaName) {
  const { projectId } = getMixpanelConfig();
  const queryPath = `/api/app/projects/${encodeURIComponent(projectId)}/schemas/${encodeURIComponent(entityType)}?entity_name=${encodeURIComponent(schemaName)}`;
  const queryResult = await mixpanelRequestDetailed('DELETE', queryPath);
  if (queryResult.ok || queryResult.status === 404) {
    return {
      method: 'query',
      status: queryResult.status,
      response: queryResult.data ?? queryResult.rawText,
    };
  }

  const pathStylePath = `/api/app/projects/${encodeURIComponent(projectId)}/schemas/${encodeURIComponent(entityType)}/${encodeURIComponent(schemaName)}`;
  const pathResult = await mixpanelRequestDetailed('DELETE', pathStylePath);
  if (pathResult.ok || pathResult.status === 404) {
    return {
      method: 'path',
      status: pathResult.status,
      response: pathResult.data ?? pathResult.rawText,
    };
  }

  const err = new Error(`Failed to delete schema ${entityType}:${schemaName}`);
  err.statusCode = 502;
  err.details = {
    queryStyle: queryResult.data ?? queryResult.rawText,
    pathStyle: pathResult.data ?? pathResult.rawText,
  };
  throw err;
}

async function applyOperations(payload) {
  const scope = normalizeScope(payload?.scope);
  if (scope === 'user_properties') {
    return applyUserPropertyOperations(payload);
  }
  return applyEventOperations(payload);
}

async function applyEventOperations(payload) {
  const selected = Array.isArray(payload?.selected) ? payload.selected : [];
  const operations = Array.isArray(payload?.operations) ? payload.operations : [];

  if (selected.length === 0) {
    const err = new Error('No rows selected.');
    err.statusCode = 400;
    throw err;
  }

  if (operations.length === 0) {
    const err = new Error('No operations selected.');
    err.statusCode = 400;
    throw err;
  }

  const hasSingleRowOnlyOperation = operations.some(
    (operation) => operation?.type === 'set_description' || operation?.type === 'set_display_name',
  );
  if (hasSingleRowOnlyOperation && selected.length > 1) {
    const err = new Error('Display name and description edits must target a single row.');
    err.statusCode = 400;
    throw err;
  }

  const preflightBackup = await createBackup('pre-operation');
  const { entries: allEntries } = await listSchemas();

  const allById = new Map();
  for (const entry of allEntries) {
    const id = schemaId(entry);
    allById.set(id, entry);
  }

  const missing = selected.filter((id) => !allById.has(id));
  if (missing.length > 0) {
    const err = new Error(`Some selected rows no longer exist: ${missing.join(', ')}`);
    err.statusCode = 409;
    throw err;
  }

  const working = new Map();
  for (const id of selected) {
    working.set(id, deepClone(allById.get(id)));
  }

  const changed = new Set();
  const toDelete = new Set();

  for (const op of operations) {
    const type = op?.type;

    if (type === 'delete') {
      for (const id of working.keys()) {
        toDelete.add(id);
      }
      continue;
    }

    for (const [id, entry] of working.entries()) {
      if (toDelete.has(id)) {
        continue;
      }

      const didChange = applyEntryOperation(entry, op);
      if (didChange) {
        changed.add(id);
      }
    }
  }

  const changedEntries = [];
  for (const id of changed) {
    if (!toDelete.has(id)) {
      changedEntries.push(working.get(id));
    }
  }

  if (changedEntries.length > 0) {
    await upsertSchemas(changedEntries, false);
  }

  const deletedIds = Array.from(toDelete);
  const deleteAttempts = [];
  for (const id of deletedIds) {
    const [entityType, ...rest] = id.split(':');
    const schemaName = rest.join(':');
    const result = await deleteSchema(entityType, schemaName);
    deleteAttempts.push({
      id,
      method: result.method,
      status: result.status,
    });
  }

  let deletionVerification = {
    requested: deletedIds.length,
    stillPresent: [],
  };
  if (deletedIds.length > 0) {
    const { entries: postDeleteEntries } = await listSchemas();
    const postDeleteIds = new Set(postDeleteEntries.map((entry) => schemaId(entry)));
    deletionVerification = {
      requested: deletedIds.length,
      stillPresent: deletedIds.filter((id) => postDeleteIds.has(id)),
    };
  }

  return {
    ok: true,
    scope: 'events',
    selectedCount: selected.length,
    changedCount: changedEntries.length,
    deletedCount: deletedIds.length,
    deleteAttempts,
    deletionVerification,
    warning:
      deletionVerification.stillPresent.length > 0
        ? 'Some deleted schemas are still present in Mixpanel. They may be getting recreated by ongoing ingestion, or there may be delete propagation delay.'
        : null,
    backup: preflightBackup,
  };
}

async function listUserPropertyRows() {
  const profileEntry = await getProfileSchemaEntry();
  const rows = toUserPropertyRows(profileEntry);
  return {
    scope: 'user_properties',
    totalSchemas: 1,
    totalRows: rows.length,
    rows,
  };
}

async function getProfileSchemaEntry() {
  const { projectId } = getMixpanelConfig();
  const response = await mixpanelRequest('GET', `/api/app/projects/${encodeURIComponent(projectId)}/schemas/profile/$user`);
  const schemaJson = extractSchemaObject(response);
  return {
    entityType: 'profile',
    name: '$user',
    schemaJson,
  };
}

function extractSchemaObject(payload) {
  if (!payload || typeof payload !== 'object') {
    return {};
  }

  if (payload.results && typeof payload.results === 'object' && !Array.isArray(payload.results)) {
    if (payload.results.schemaJson && typeof payload.results.schemaJson === 'object') {
      return payload.results.schemaJson;
    }
    return payload.results;
  }

  const entries = extractEntries(payload);
  if (entries.length > 0) {
    return getSchema(entries[0]);
  }

  return {};
}

function toUserPropertyRows(profileEntry) {
  const schema = getSchema(profileEntry);
  const properties = schema?.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const rows = [];

  for (const [propertyName, propertySchemaRaw] of Object.entries(properties)) {
    const propertySchema = propertySchemaRaw && typeof propertySchemaRaw === 'object' ? propertySchemaRaw : {};
    const metadata = ensureMixpanelMetadata(propertySchema);
    const displayName = metadata.displayName || '';
    const description = propertySchema.description || '';
    const tags = normalizeTagList(metadata.tags);

    rows.push({
      id: `profile:$user:${propertyName}`,
      entityType: 'profile_property',
      schemaName: propertyName,
      displayName,
      description,
      tags,
      hidden: Boolean(metadata.hidden),
      dropped: Boolean(metadata.dropped),
      propertyCount: countProperties({ schemaJson: propertySchema }, propertySchema),
      searchText: [propertyName, displayName, description, tags.join(' ')].join(' ').toLowerCase(),
    });
  }

  rows.sort((a, b) => a.schemaName.localeCompare(b.schemaName));
  return rows;
}

function parseUserPropertyId(id) {
  const match = /^profile:\$user:(.+)$/.exec(String(id || ''));
  if (!match) {
    return null;
  }
  return match[1];
}

async function applyUserPropertyOperations(payload) {
  const selected = Array.isArray(payload?.selected) ? payload.selected : [];
  const operations = Array.isArray(payload?.operations) ? payload.operations : [];

  if (selected.length === 0) {
    const err = new Error('No rows selected.');
    err.statusCode = 400;
    throw err;
  }

  if (operations.length === 0) {
    const err = new Error('No operations selected.');
    err.statusCode = 400;
    throw err;
  }

  const hasSingleRowOnlyOperation = operations.some(
    (operation) => operation?.type === 'set_description' || operation?.type === 'set_display_name',
  );
  if (hasSingleRowOnlyOperation && selected.length > 1) {
    const err = new Error('Display name and description edits must target a single row.');
    err.statusCode = 400;
    throw err;
  }

  const propertyNames = selected.map((id) => parseUserPropertyId(id));
  if (propertyNames.some((name) => !name)) {
    const err = new Error('Invalid user property selection payload.');
    err.statusCode = 400;
    throw err;
  }

  const preflightBackup = await createBackup('pre-operation');
  const profileEntry = await getProfileSchemaEntry();
  const workingEntry = deepClone(profileEntry);
  const workingSchema = getSchema(workingEntry);
  if (!workingSchema.properties || typeof workingSchema.properties !== 'object') {
    workingSchema.properties = {};
  }

  const properties = workingSchema.properties;
  const missing = propertyNames.filter((name) => !Object.prototype.hasOwnProperty.call(properties, name));
  if (missing.length > 0) {
    const err = new Error(`Some selected user properties no longer exist: ${missing.join(', ')}`);
    err.statusCode = 409;
    throw err;
  }

  const changed = new Set();
  const toDelete = new Set();

  for (const op of operations) {
    const type = op?.type;
    if (type === 'delete') {
      for (const name of propertyNames) {
        toDelete.add(name);
      }
      continue;
    }

    for (const name of propertyNames) {
      if (toDelete.has(name)) {
        continue;
      }
      const propertySchema = properties[name];
      const didChange = applyProfilePropertyOperation(propertySchema, op);
      if (didChange) {
        changed.add(name);
      }
    }
  }

  for (const name of toDelete) {
    if (Object.prototype.hasOwnProperty.call(properties, name)) {
      delete properties[name];
      changed.add(name);
    }
  }

  if (changed.size > 0) {
    await upsertSchemas([workingEntry], false);
  }

  const postProfileEntry = await getProfileSchemaEntry();
  const postSchema = getSchema(postProfileEntry);
  const postProperties = postSchema?.properties && typeof postSchema.properties === 'object' ? postSchema.properties : {};
  const stillPresentPropertyNames = Array.from(toDelete).filter((name) =>
    Object.prototype.hasOwnProperty.call(postProperties, name),
  );
  const changedPropertyNames = Array.from(changed).filter((name) => !toDelete.has(name));

  return {
    ok: true,
    scope: 'user_properties',
    selectedCount: selected.length,
    changedCount: changedPropertyNames.length,
    deletedCount: toDelete.size,
    deletionVerification: {
      requested: toDelete.size,
      stillPresent: stillPresentPropertyNames.map((name) => `profile:$user:${name}`),
    },
    warning:
      stillPresentPropertyNames.length > 0
        ? 'Some user properties are still present after delete. This can happen due to propagation delay or incoming profile updates.'
        : null,
    backup: preflightBackup,
  };
}

function applyProfilePropertyOperation(propertySchemaRaw, operation) {
  if (!operation || !operation.type || !propertySchemaRaw || typeof propertySchemaRaw !== 'object') {
    return false;
  }

  const propertySchema = propertySchemaRaw;
  const metadata = ensureMixpanelMetadata(propertySchema);
  let changed = false;

  if (operation.type === 'add_tags') {
    const tags = normalizeTagList(operation.tags);
    if (tags.length === 0) {
      return false;
    }

    const current = normalizeTagList(metadata.tags);
    const merged = Array.from(new Set([...current, ...tags]));
    if (JSON.stringify(current) !== JSON.stringify(merged)) {
      metadata.tags = merged;
      changed = true;
    }
  }

  if (operation.type === 'remove_tags') {
    const tags = normalizeTagList(operation.tags);
    if (tags.length === 0) {
      return false;
    }

    const current = normalizeTagList(metadata.tags);
    const next = current.filter((tag) => !tags.includes(tag));
    if (JSON.stringify(current) !== JSON.stringify(next)) {
      metadata.tags = next;
      changed = true;
    }
  }

  if (operation.type === 'set_hidden') {
    const nextValue = Boolean(operation.value);
    if (Boolean(metadata.hidden) !== nextValue) {
      metadata.hidden = nextValue;
      changed = true;
    }
  }

  if (operation.type === 'set_dropped') {
    const nextValue = Boolean(operation.value);
    if (Boolean(metadata.dropped) !== nextValue) {
      metadata.dropped = nextValue;
      changed = true;
    }
  }

  if (operation.type === 'set_description') {
    const nextDescription = String(operation.value || '').trim();
    const currentDescription = String(propertySchema.description || '').trim();
    if (currentDescription !== nextDescription) {
      propertySchema.description = nextDescription;
      changed = true;
    }
  }

  if (operation.type === 'set_display_name') {
    const nextDisplayName = String(operation.value || '').trim();
    const currentDisplayName = String(metadata.displayName || '').trim();
    if (currentDisplayName !== nextDisplayName) {
      metadata.displayName = nextDisplayName;
      changed = true;
    }
  }

  return changed;
}

function applyEntryOperation(entry, operation) {
  if (!operation || !operation.type) {
    return false;
  }

  const schema = getSchema(entry);
  const metadata = ensureMixpanelMetadata(schema);
  let changed = false;

  if (operation.type === 'add_tags') {
    const tags = normalizeTagList(operation.tags);
    if (tags.length === 0) {
      return false;
    }

    const current = normalizeTagList(metadata.tags);
    const merged = Array.from(new Set([...current, ...tags]));
    if (JSON.stringify(current) !== JSON.stringify(merged)) {
      metadata.tags = merged;
      changed = true;
    }
  }

  if (operation.type === 'remove_tags') {
    const tags = normalizeTagList(operation.tags);
    if (tags.length === 0) {
      return false;
    }

    const current = normalizeTagList(metadata.tags);
    const next = current.filter((tag) => !tags.includes(tag));
    if (JSON.stringify(current) !== JSON.stringify(next)) {
      metadata.tags = next;
      changed = true;
    }
  }

  if (operation.type === 'set_hidden') {
    const nextValue = Boolean(operation.value);
    if (Boolean(metadata.hidden) !== nextValue) {
      metadata.hidden = nextValue;
      changed = true;
    }
  }

  if (operation.type === 'set_dropped') {
    const nextValue = Boolean(operation.value);
    if (Boolean(metadata.dropped) !== nextValue) {
      metadata.dropped = nextValue;
      changed = true;
    }
  }

  if (operation.type === 'set_description') {
    const nextDescription = String(operation.value || '').trim();
    const currentDescription = String(schema.description || '').trim();
    if (currentDescription !== nextDescription) {
      schema.description = nextDescription;
      changed = true;
    }
  }

  if (operation.type === 'set_display_name') {
    const nextDisplayName = String(operation.value || '').trim();
    const currentDisplayName = String(metadata.displayName || schema.displayName || '').trim();
    if (currentDisplayName !== nextDisplayName) {
      metadata.displayName = nextDisplayName;
      schema.displayName = nextDisplayName;
      changed = true;
    }
  }

  return changed;
}

function toTableRows(entries, options = {}) {
  const rows = [];

  for (const entry of entries) {
    const schema = getSchema(entry);
    const metadata = schema?.metadata?.['com.mixpanel'] || {};
    const entityType = entry.entityType || schema.entityType || 'event';
    const schemaName = entry.schemaName || entry.name || schema.name || '';

    if (options.entityType && entityType !== options.entityType) {
      continue;
    }

    const displayName = metadata.displayName || schema.displayName || '';
    const tags = normalizeTagList(metadata.tags);
    const description = schema.description || '';
    const propertyCount = countProperties(entry, schema);

    rows.push({
      id: `${entityType}:${schemaName}`,
      entityType,
      schemaName,
      displayName,
      description,
      tags,
      hidden: Boolean(metadata.hidden),
      dropped: Boolean(metadata.dropped),
      propertyCount,
      searchText: [entityType, schemaName, displayName, description, tags.join(' ')].join(' ').toLowerCase(),
    });
  }

  rows.sort((a, b) => a.schemaName.localeCompare(b.schemaName));
  return rows;
}

function getSchema(entry) {
  if (entry && typeof entry.schemaJson === 'object' && entry.schemaJson) {
    return entry.schemaJson;
  }
  if (entry && typeof entry.schema === 'object' && entry.schema) {
    return entry.schema;
  }
  return {};
}

function ensureMixpanelMetadata(schema) {
  if (!schema.metadata || typeof schema.metadata !== 'object') {
    schema.metadata = {};
  }
  if (!schema.metadata['com.mixpanel'] || typeof schema.metadata['com.mixpanel'] !== 'object') {
    schema.metadata['com.mixpanel'] = {};
  }
  return schema.metadata['com.mixpanel'];
}

function schemaId(entry) {
  const schema = getSchema(entry);
  const entityType = entry.entityType || schema.entityType || 'event';
  const schemaName = entry.schemaName || entry.name || schema.name || '';
  return `${entityType}:${schemaName}`;
}

function extractEntries(payload) {
  if (Array.isArray(payload)) {
    return payload;
  }

  if (!payload || typeof payload !== 'object') {
    return [];
  }

  const directKeys = ['entries', 'results', 'schemas', 'items'];
  for (const key of directKeys) {
    if (Array.isArray(payload[key])) {
      return payload[key];
    }
  }

  if (payload.data && typeof payload.data === 'object') {
    for (const key of directKeys) {
      if (Array.isArray(payload.data[key])) {
        return payload.data[key];
      }
    }
  }

  return [];
}

async function createBackup(reason) {
  await fsp.mkdir(BACKUP_DIR, { recursive: true });
  const { entries } = await listSchemas();
  const now = new Date();
  const id = `${now.toISOString().replace(/[:.]/g, '-')}-${slugify(reason || 'backup')}`;
  const filename = `${id}.json`;
  const filepath = path.join(BACKUP_DIR, filename);

  const content = {
    id,
    createdAt: now.toISOString(),
    reason: reason || 'backup',
    count: entries.length,
    entries,
  };

  await fsp.writeFile(filepath, JSON.stringify(content, null, 2));

  return {
    id,
    filename,
    createdAt: content.createdAt,
    reason: content.reason,
    count: content.count,
  };
}

async function listBackups() {
  await fsp.mkdir(BACKUP_DIR, { recursive: true });
  const files = await fsp.readdir(BACKUP_DIR);
  const jsonFiles = files.filter((name) => name.endsWith('.json')).sort().reverse();

  const backups = [];
  for (const filename of jsonFiles) {
    const filepath = path.join(BACKUP_DIR, filename);
    const raw = await fsp.readFile(filepath, 'utf8');
    const parsed = parseJson(raw) || {};

    backups.push({
      id: parsed.id || filename.replace(/\.json$/, ''),
      filename,
      createdAt: parsed.createdAt || null,
      reason: parsed.reason || null,
      count: Array.isArray(parsed.entries) ? parsed.entries.length : Number(parsed.count || 0),
    });
  }

  return backups;
}

async function restoreBackup(backupId) {
  if (!backupId) {
    const err = new Error('Missing backup ID.');
    err.statusCode = 400;
    throw err;
  }

  const filename = backupId.endsWith('.json') ? backupId : `${backupId}.json`;
  const filepath = path.join(BACKUP_DIR, filename);

  await fsp.access(filepath);
  const raw = await fsp.readFile(filepath, 'utf8');
  const backup = parseJson(raw);

  if (!backup || !Array.isArray(backup.entries)) {
    const err = new Error('Invalid backup file.');
    err.statusCode = 400;
    throw err;
  }

  const safeguard = await createBackup('pre-restore');
  await upsertSchemas(backup.entries, true);

  return {
    ok: true,
    restoredBackupId: backupId,
    restoredCount: backup.entries.length,
    safeguard,
  };
}

function normalizeTagList(value) {
  if (Array.isArray(value)) {
    return value.map((tag) => String(tag).trim()).filter(Boolean);
  }

  if (typeof value === 'string') {
    return value
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean);
  }

  return [];
}

function normalizeScope(value) {
  return value === 'user_properties' ? 'user_properties' : 'events';
}

function extractMixpanelErrorMessage(details) {
  if (!details) {
    return '';
  }

  if (typeof details === 'string') {
    return details;
  }

  if (Array.isArray(details)) {
    return details.map((item) => extractMixpanelErrorMessage(item)).filter(Boolean).join(' | ');
  }

  if (typeof details === 'object') {
    if (typeof details.error === 'string' && details.error.trim()) {
      return details.error.trim();
    }

    if (details.queryStyle || details.pathStyle) {
      const queryMessage = extractMixpanelErrorMessage(details.queryStyle);
      const pathMessage = extractMixpanelErrorMessage(details.pathStyle);
      return [queryMessage, pathMessage].filter(Boolean).join(' | ');
    }

    const values = Object.values(details)
      .map((value) => extractMixpanelErrorMessage(value))
      .filter(Boolean);
    return values.join(' | ');
  }

  return '';
}

function countProperties(entry, schema) {
  const candidates = [
    schema?.properties,
    entry?.properties,
    schema?.schemaProperties,
    entry?.schemaProperties,
    schema?.propertiesByName,
    entry?.propertiesByName,
  ];

  for (const value of candidates) {
    if (Array.isArray(value)) {
      return value.length;
    }
    if (value && typeof value === 'object') {
      const directSize = Object.keys(value).length;
      if (directSize > 0) {
        return directSize;
      }
    }
  }

  return Math.max(findNestedPropertyMapSize(schema), findNestedPropertyMapSize(entry));
}

function findNestedPropertyMapSize(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) {
    return 0;
  }

  let max = 0;

  if (Array.isArray(node)) {
    for (const item of node) {
      const nested = findNestedPropertyMapSize(item, depth + 1);
      if (nested > max) {
        max = nested;
      }
    }
    return max;
  }

  for (const key of ['properties', 'schemaProperties', 'propertiesByName']) {
    const value = node[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const size = Object.keys(value).length;
      if (size > max) {
        max = size;
      }
    }
  }

  for (const value of Object.values(node)) {
    const nested = findNestedPropertyMapSize(value, depth + 1);
    if (nested > max) {
      max = nested;
    }
  }

  return max;
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const idx = trimmed.indexOf('=');
    if (idx === -1) {
      continue;
    }

    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();

    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }

    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

async function serveStatic(pathname, res) {
  const safePath = sanitizePublicPath(pathname);
  const target = safePath === '/' ? '/index.html' : safePath;
  const fullPath = path.join(PUBLIC_DIR, target);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    return sendJson(res, 400, { error: 'Invalid path' });
  }

  try {
    const stat = await fsp.stat(fullPath);
    if (!stat.isFile()) {
      return sendJson(res, 404, { error: 'Not found' });
    }

    const ext = path.extname(fullPath).toLowerCase();
    const type = contentTypeFromExt(ext);
    const body = await fsp.readFile(fullPath);

    res.writeHead(200, { 'Content-Type': type });
    res.end(body);
  } catch {
    if (target === '/index.html') {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Frontend build not found. Run \"npm run dev\" for local development or \"npm run build\" before \"npm start\".');
      return;
    }
    sendJson(res, 404, { error: 'Not found' });
  }
}

function sanitizePublicPath(pathname) {
  let normalized = pathname || '/';
  if (!normalized.startsWith('/')) {
    normalized = `/${normalized}`;
  }
  return path.posix.normalize(normalized);
}

function contentTypeFromExt(ext) {
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.js') return 'text/javascript; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      const err = new Error('Request body too large.');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }

  if (chunks.length === 0) {
    return {};
  }

  const text = Buffer.concat(chunks).toString('utf8');
  const parsed = parseJson(text);
  if (!parsed || typeof parsed !== 'object') {
    const err = new Error('Invalid JSON body.');
    err.statusCode = 400;
    throw err;
  }

  return parsed;
}

function parseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function slugify(value) {
  return String(value || 'backup')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50) || 'backup';
}
