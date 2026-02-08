import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, BookOpen, CheckCircle2, Loader2, RefreshCw, Trash2, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';

const initialBulkState = {
  addTagsEnabled: false,
  addTags: '',
  removeTagsEnabled: false,
  removeTags: '',
  hiddenEnabled: false,
  hiddenValue: 'true',
  droppedEnabled: false,
  droppedValue: 'true',
  deleteEnabled: false,
};

export default function App() {
  const [page, setPage] = useState('events');
  const [rows, setRows] = useState([]);
  const [backups, setBackups] = useState([]);
  const [search, setSearch] = useState('');
  const [hiddenFilter, setHiddenFilter] = useState('all');
  const [droppedFilter, setDroppedFilter] = useState('all');
  const [selectedTagFilters, setSelectedTagFilters] = useState([]);
  const [tagPopoverOpen, setTagPopoverOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [status, setStatus] = useState({ message: '', error: false });
  const [busy, setBusy] = useState(false);
  const [dropPermissionDenied, setDropPermissionDenied] = useState(false);

  const [bulkState, setBulkState] = useState(initialBulkState);

  const [editingId, setEditingId] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editDescription, setEditDescription] = useState('');

  const [readmeOpen, setReadmeOpen] = useState(false);
  const [toasts, setToasts] = useState([]);

  const selectAllRef = useRef(null);
  const tagPopoverRef = useRef(null);

  const allTags = useMemo(() => {
    const unique = new Set();
    for (const row of rows) {
      for (const tag of row.tags || []) {
        unique.add(String(tag));
      }
    }
    return Array.from(unique).sort((a, b) => a.localeCompare(b));
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const requiredTags = selectedTagFilters.map((tag) => tag.toLowerCase());

    return rows.filter((row) => {
      if (q && !row.searchText.includes(q)) return false;
      if (hiddenFilter === 'hidden' && !row.hidden) return false;
      if (hiddenFilter === 'visible' && row.hidden) return false;
      if (droppedFilter === 'dropped' && !row.dropped) return false;
      if (droppedFilter === 'not_dropped' && row.dropped) return false;

      if (requiredTags.length > 0) {
        const rowTags = Array.isArray(row.tags) ? row.tags.map((tag) => String(tag).toLowerCase()) : [];
        for (const tag of requiredTags) {
          if (!rowTags.includes(tag)) return false;
        }
      }

      return true;
    });
  }, [rows, search, hiddenFilter, droppedFilter, selectedTagFilters]);

  const selectedCount = selectedIds.size;
  const visibleSelectedCount = filteredRows.filter((row) => selectedIds.has(row.id)).length;
  const allVisibleSelected = filteredRows.length > 0 && visibleSelectedCount === filteredRows.length;

  useEffect(() => {
    if (!selectAllRef.current) return;
    selectAllRef.current.indeterminate = visibleSelectedCount > 0 && !allVisibleSelected;
  }, [visibleSelectedCount, allVisibleSelected]);

  useEffect(() => {
    setSelectedIds(new Set());
    setEditingId('');
    setSelectedTagFilters([]);
    setTagPopoverOpen(false);
    void refreshAll();
  }, [page]);

  useEffect(() => {
    function handleClickOutside(event) {
      if (!tagPopoverRef.current) return;
      if (!tagPopoverRef.current.contains(event.target)) {
        setTagPopoverOpen(false);
      }
    }

    if (tagPopoverOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [tagPopoverOpen]);

  function pushToast(message, variant = 'success') {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setToasts((prev) => [...prev, { id, message, variant }]);

    setTimeout(() => {
      setToasts((prev) => prev.filter((toast) => toast.id !== id));
    }, 3200);
  }

  function dismissToast(id) {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }

  async function refreshAll() {
    setBusy(true);
    setStatus({ message: `Loading ${pageLabel(page).toLowerCase()} and backups...`, error: false });

    try {
      await Promise.all([loadSchemas(), loadBackups()]);
    } catch (error) {
      setStatus({ message: `Failed to refresh: ${error.message}`, error: true });
    } finally {
      setBusy(false);
    }
  }

  async function loadSchemas() {
    const response = await fetchJson(`/api/schemas?scope=${encodeURIComponent(page)}`);
    const nextRows = Array.isArray(response.rows) ? response.rows : [];

    setRows(nextRows);
    setSelectedIds((prev) => {
      const available = new Set(nextRows.map((row) => row.id));
      const pruned = new Set();
      for (const id of prev) {
        if (available.has(id)) pruned.add(id);
      }
      return pruned;
    });

    setStatus({
      message: `Loaded ${response.totalRows} ${page === 'events' ? 'events' : 'user properties'} (${response.totalSchemas} schemas).`,
      error: false,
    });
  }

  async function loadBackups() {
    const response = await fetchJson('/api/backups');
    setBackups(Array.isArray(response.backups) ? response.backups : []);
  }

  function toggleRowSelection(rowId, checked) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(rowId);
      else next.delete(rowId);
      return next;
    });
  }

  function toggleSelectVisible(checked) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const row of filteredRows) {
        if (checked) next.add(row.id);
        else next.delete(row.id);
      }
      return next;
    });
  }

  function patchBulkState(key, value) {
    setBulkState((prev) => ({ ...prev, [key]: value }));
  }

  function buildBulkOperations() {
    const operations = [];

    if (bulkState.addTagsEnabled) {
      operations.push({ type: 'add_tags', tags: splitTags(bulkState.addTags) });
    }

    if (bulkState.removeTagsEnabled) {
      operations.push({ type: 'remove_tags', tags: splitTags(bulkState.removeTags) });
    }

    if (bulkState.hiddenEnabled) {
      operations.push({ type: 'set_hidden', value: bulkState.hiddenValue === 'true' });
    }

    if (bulkState.droppedEnabled) {
      operations.push({ type: 'set_dropped', value: bulkState.droppedValue === 'true' });
    }

    if (bulkState.deleteEnabled) {
      operations.push({ type: 'delete' });
    }

    return operations;
  }

  async function applyBulkOperations() {
    const selected = Array.from(selectedIds);
    const operations = buildBulkOperations();

    if (selected.length === 0) {
      setStatus({ message: 'Select at least one row first.', error: true });
      return;
    }

    if (operations.length === 0) {
      setStatus({ message: 'Select at least one bulk operation first.', error: true });
      return;
    }

    const summary = operations
      .map((op) => {
        if (op.type === 'add_tags') return `Add tags: ${op.tags.join(', ') || '(none)'}`;
        if (op.type === 'remove_tags') return `Remove tags: ${op.tags.join(', ') || '(none)'}`;
        if (op.type === 'set_hidden') return `Set hidden: ${String(op.value)}`;
        if (op.type === 'set_dropped') return `Set dropped: ${String(op.value)}`;
        if (op.type === 'delete') return `Delete selected ${page === 'events' ? 'events' : 'user properties'}`;
        return op.type;
      })
      .join('\n');

    const confirmed = window.confirm(
      `Apply ${operations.length} operation(s) to ${selected.length} selected row(s)?\n\n${summary}\n\nA backup will be created before changes.`,
    );
    if (!confirmed) return;

    setBusy(true);
    setStatus({ message: 'Applying operations...', error: false });

    try {
      const response = await fetchJson('/api/operations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selected, operations, scope: page }),
      });

      const stillPresent = Array.isArray(response?.deletionVerification?.stillPresent)
        ? response.deletionVerification.stillPresent
        : [];
      if (stillPresent.length > 0) {
        setStatus({
          message: `Completed with warning: ${stillPresent.length} deleted row(s) still appear in Mixpanel.`,
          error: true,
        });
        pushToast(
          `${stillPresent.length} deleted row(s) still appear. They may be recreated by incoming data or still propagating.`,
          'warning',
        );
      } else {
        setStatus({
          message: `Done. Changed ${response.changedCount}, deleted ${response.deletedCount}. Backup: ${response.backup.id}`,
          error: false,
        });
        pushToast('Bulk operation completed successfully.');
      }
      await refreshAll();
    } catch (error) {
      if (isDropPermissionError(error.message)) {
        setDropPermissionDenied(true);
        setBulkState((prev) => ({
          ...prev,
          droppedEnabled: false,
        }));
        pushToast(
          "This service account can't set Dropped. Ask a project admin to grant drop_events_properties permission.",
          'warning',
        );
      }
      setStatus({ message: `Failed to apply operations: ${error.message}`, error: true });
    } finally {
      setBusy(false);
    }
  }

  function startInlineEdit(row) {
    setEditingId(row.id);
    setEditDisplayName(row.displayName || '');
    setEditDescription(row.description || '');
  }

  function cancelInlineEdit() {
    setEditingId('');
    setEditDisplayName('');
    setEditDescription('');
  }

  async function saveInlineEdit(row) {
    const nextDisplay = editDisplayName.trim();
    const nextDescription = editDescription.trim();

    const operations = [];
    if ((row.displayName || '').trim() !== nextDisplay) {
      operations.push({ type: 'set_display_name', value: nextDisplay });
    }
    if ((row.description || '').trim() !== nextDescription) {
      operations.push({ type: 'set_description', value: nextDescription });
    }

    if (operations.length === 0) {
      cancelInlineEdit();
      return;
    }

    const confirmed = window.confirm(
      `Save edits for ${row.schemaName}?\n\nDisplay name: ${nextDisplay || '(empty)'}\nDescription: ${nextDescription || '(empty)'}\n\nA backup will be created before update.`,
    );
    if (!confirmed) return;

    setBusy(true);
    setStatus({ message: `Updating ${row.schemaName}...`, error: false });

    try {
      await fetchJson('/api/operations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selected: [row.id], operations, scope: page }),
      });

      cancelInlineEdit();
      setStatus({ message: `Updated ${row.schemaName}.`, error: false });
      pushToast(`Updated ${row.schemaName}.`);
      await refreshAll();
    } catch (error) {
      setStatus({ message: `Update failed: ${error.message}`, error: true });
    } finally {
      setBusy(false);
    }
  }

  async function deleteSingleRow(row) {
    const targetLabel = page === 'events' ? 'event' : 'user property';
    const confirmed = window.confirm(
      `Delete ${row.schemaName}?\n\nThis will remove the ${targetLabel} schema from Lexicon. A backup is created before deletion.`,
    );
    if (!confirmed) return;

    setBusy(true);
    setStatus({ message: `Deleting ${row.schemaName}...`, error: false });

    try {
      const response = await fetchJson('/api/operations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          selected: [row.id],
          operations: [{ type: 'delete' }],
          scope: page,
        }),
      });

      if (editingId === row.id) {
        cancelInlineEdit();
      }

      const stillPresent = Array.isArray(response?.deletionVerification?.stillPresent)
        ? response.deletionVerification.stillPresent
        : [];
      if (stillPresent.includes(row.id)) {
        setStatus({ message: `Delete requested, but ${row.schemaName} still appears in Mixpanel.`, error: true });
        pushToast(`${row.schemaName} still appears after delete.`, 'warning');
      } else {
        setStatus({ message: `Deleted ${row.schemaName}.`, error: false });
        pushToast(`Deleted ${row.schemaName}.`);
      }
      await refreshAll();
    } catch (error) {
      setStatus({ message: `Delete failed: ${error.message}`, error: true });
    } finally {
      setBusy(false);
    }
  }

  async function createBackup() {
    const confirmed = window.confirm('Create a backup snapshot of current Lexicon schemas?');
    if (!confirmed) return;

    setBusy(true);
    setStatus({ message: 'Creating backup...', error: false });
    try {
      const response = await fetchJson('/api/backups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'manual-from-ui' }),
      });

      setStatus({ message: `Backup created: ${response.id}`, error: false });
      pushToast('Backup created successfully.');
      await loadBackups();
    } catch (error) {
      setStatus({ message: `Backup failed: ${error.message}`, error: true });
    } finally {
      setBusy(false);
    }
  }

  async function restoreBackup(backupId) {
    const confirmed = window.confirm(
      `Restore backup ${backupId}?\n\nCurrent state will be overwritten. A safeguard backup will be created first.`,
    );
    if (!confirmed) return;

    setBusy(true);
    setStatus({ message: `Restoring backup ${backupId}...`, error: false });

    try {
      const response = await fetchJson(`/api/backups/${encodeURIComponent(backupId)}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });

      setStatus({ message: `Restore complete. Restored ${response.restoredCount} schemas.`, error: false });
      pushToast('Backup restored successfully.');
      setSelectedIds(new Set());
      cancelInlineEdit();
      await refreshAll();
    } catch (error) {
      setStatus({ message: `Restore failed: ${error.message}`, error: true });
    } finally {
      setBusy(false);
    }
  }

  function toggleTagFilter(tag, checked) {
    setSelectedTagFilters((prev) => {
      if (checked) {
        if (prev.includes(tag)) return prev;
        return [...prev, tag].sort((a, b) => a.localeCompare(b));
      }
      return prev.filter((value) => value !== tag);
    });
  }

  function selectAllTagFilters() {
    setSelectedTagFilters(allTags);
  }

  function clearTagFilters() {
    setSelectedTagFilters([]);
  }

  return (
    <>
      <div className="min-h-screen px-4 py-5 md:px-6">
        <div className="mx-auto max-w-[1600px] space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-start justify-between gap-3 pb-3">
              <div className="space-y-3">
                <div>
                  <CardTitle>Mixpanel Lexicon Manager</CardTitle>
                  <CardDescription>
                    Bulk operations for tags/flags with backup safety. Display name and description are edited per-row.
                  </CardDescription>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant={page === 'events' ? 'default' : 'outline'}
                    onClick={() => setPage('events')}
                    disabled={busy}
                  >
                    Events
                  </Button>
                  <Button
                    variant={page === 'user_properties' ? 'default' : 'outline'}
                    onClick={() => setPage('user_properties')}
                    disabled={busy}
                  >
                    User Properties
                  </Button>
                </div>
              </div>

              <Button variant="outline" onClick={() => setReadmeOpen(true)}>
                <BookOpen className="h-4 w-4" />
                Read Me
              </Button>
            </CardHeader>
          </Card>

          <div className="grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
            <Card className="h-fit">
              <CardHeader>
                <CardTitle>Bulk Operations</CardTitle>
                <CardDescription>
                  Use this for tags, hidden/dropped, and delete on {page === 'events' ? 'events' : 'user properties'}.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2 rounded-md border p-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox
                      checked={bulkState.addTagsEnabled}
                      onChange={(event) => patchBulkState('addTagsEnabled', event.target.checked)}
                    />
                    Add tags
                  </label>
                  <Input
                    value={bulkState.addTags}
                    onChange={(event) => patchBulkState('addTags', event.target.value)}
                    placeholder="analytics, growth"
                  />
                </div>

                <div className="space-y-2 rounded-md border p-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox
                      checked={bulkState.removeTagsEnabled}
                      onChange={(event) => patchBulkState('removeTagsEnabled', event.target.checked)}
                    />
                    Remove tags
                  </label>
                  <Input
                    value={bulkState.removeTags}
                    onChange={(event) => patchBulkState('removeTags', event.target.value)}
                    placeholder="deprecated, old"
                  />
                </div>

                <div className="space-y-2 rounded-md border p-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox
                      checked={bulkState.hiddenEnabled}
                      onChange={(event) => patchBulkState('hiddenEnabled', event.target.checked)}
                    />
                    Set hidden
                  </label>
                  <Select
                    value={bulkState.hiddenValue}
                    onChange={(event) => patchBulkState('hiddenValue', event.target.value)}
                  >
                    <option value="true">Hidden</option>
                    <option value="false">Visible</option>
                  </Select>
                </div>

                <div className="space-y-2 rounded-md border p-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox
                      checked={bulkState.droppedEnabled}
                      disabled={dropPermissionDenied}
                      onChange={(event) => patchBulkState('droppedEnabled', event.target.checked)}
                    />
                    Set dropped
                  </label>
                  <Select
                    value={bulkState.droppedValue}
                    disabled={dropPermissionDenied}
                    onChange={(event) => patchBulkState('droppedValue', event.target.value)}
                  >
                    <option value="true">Dropped</option>
                    <option value="false">Not dropped</option>
                  </Select>
                  {dropPermissionDenied ? (
                    <p className="text-xs text-amber-700">
                      Missing Mixpanel permission: <code>drop_events_properties</code>.
                    </p>
                  ) : null}
                </div>

                <div className="space-y-2 rounded-md border border-red-200 bg-red-50 p-3">
                  <label className="flex items-center gap-2 text-sm font-medium text-red-700">
                    <Checkbox
                      checked={bulkState.deleteEnabled}
                      onChange={(event) => patchBulkState('deleteEnabled', event.target.checked)}
                    />
                    Delete selected rows
                  </label>
                </div>

                <Button onClick={applyBulkOperations} className="w-full" disabled={busy}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  Apply Selected Operations
                </Button>

                <div className="space-y-2 border-t pt-4">
                  <p className="text-sm font-medium">Backups</p>
                  <Button variant="outline" className="w-full" onClick={createBackup} disabled={busy}>
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    Create backup now
                  </Button>
                  <div className="max-h-72 space-y-2 overflow-auto pr-1">
                    {backups.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No backups yet.</p>
                    ) : (
                      backups.map((backup) => (
                        <div key={backup.id} className="rounded-md border p-3 text-xs">
                          <p className="truncate font-medium">{backup.id}</p>
                          <p className="text-muted-foreground">{formatDateTime(backup.createdAt)}</p>
                          <p>{backup.count} schemas</p>
                          <p className="truncate text-muted-foreground">{backup.reason || '-'}</p>
                          <Button
                            variant="outline"
                            size="sm"
                            className="mt-2 w-full"
                            onClick={() => restoreBackup(backup.id)}
                            disabled={busy}
                          >
                            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                            Restore
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={`Search ${page === 'events' ? 'events' : 'user properties'} by name, display name, description, tags`}
                    className="min-w-[260px] flex-1"
                  />

                  <Select value={hiddenFilter} onChange={(event) => setHiddenFilter(event.target.value)} className="w-44">
                    <option value="all">All hidden</option>
                    <option value="hidden">Hidden only</option>
                    <option value="visible">Visible only</option>
                  </Select>

                  <Select
                    value={droppedFilter}
                    onChange={(event) => setDroppedFilter(event.target.value)}
                    className="w-44"
                  >
                    <option value="all">All dropped</option>
                    <option value="dropped">Dropped only</option>
                    <option value="not_dropped">Not dropped only</option>
                  </Select>

                  <div className="relative" ref={tagPopoverRef}>
                    <Button
                      variant="outline"
                      onClick={() => setTagPopoverOpen((open) => !open)}
                      className="min-w-[170px] justify-between"
                    >
                      {selectedTagFilters.length > 0 ? `Tags (${selectedTagFilters.length})` : 'Tags (all)'}
                    </Button>
                    {tagPopoverOpen ? (
                      <div className="absolute right-0 z-30 mt-2 w-80 rounded-md border bg-white p-3 shadow-lg">
                        <div className="mb-2 flex items-center justify-between">
                          <p className="text-sm font-medium">Tag filters</p>
                          <button
                            type="button"
                            className="text-xs text-muted-foreground hover:underline"
                            onClick={() => setTagPopoverOpen(false)}
                          >
                            Close
                          </button>
                        </div>
                        <div className="mb-2 flex gap-2">
                          <Button size="sm" variant="outline" onClick={selectAllTagFilters} className="flex-1">
                            Select all
                          </Button>
                          <Button size="sm" variant="outline" onClick={clearTagFilters} className="flex-1">
                            Clear
                          </Button>
                        </div>
                        <div className="max-h-56 space-y-2 overflow-auto pr-1">
                          {allTags.length === 0 ? (
                            <p className="text-sm text-muted-foreground">No tags found.</p>
                          ) : (
                            allTags.map((tag) => (
                              <label key={tag} className="flex items-center gap-2 text-sm">
                                <Checkbox
                                  checked={selectedTagFilters.includes(tag)}
                                  onChange={(event) => toggleTagFilter(tag, event.target.checked)}
                                />
                                <span className="truncate">{tag}</span>
                              </label>
                            ))
                          )}
                        </div>
                      </div>
                    ) : null}
                  </div>

                  <Button variant="outline" onClick={refreshAll} disabled={busy}>
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                    Refresh
                  </Button>
                </div>

                <div className="flex items-center justify-between text-sm text-muted-foreground">
                  <span>{selectedCount} selected</span>
                  <span>{filteredRows.length} rows shown</span>
                </div>

                <div
                  className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm ${status.error ? 'border-red-200 text-red-700' : 'text-muted-foreground'}`}
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  <span>{status.message || 'Ready.'}</span>
                </div>
              </CardHeader>

              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">
                        <Checkbox
                          ref={selectAllRef}
                          checked={allVisibleSelected}
                          onChange={(event) => toggleSelectVisible(event.target.checked)}
                          disabled={filteredRows.length === 0}
                        />
                      </TableHead>
                      <TableHead>{page === 'events' ? 'Event' : 'User Property'}</TableHead>
                      <TableHead>Display name</TableHead>
                      <TableHead>Description</TableHead>
                      <TableHead>Tags</TableHead>
                      <TableHead>Hidden</TableHead>
                      <TableHead>Dropped</TableHead>
                      <TableHead>Properties</TableHead>
                      <TableHead className="w-48">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredRows.map((row) => {
                      const editing = editingId === row.id;
                      return (
                        <TableRow key={row.id}>
                          <TableCell>
                            <Checkbox
                              checked={selectedIds.has(row.id)}
                              onChange={(event) => toggleRowSelection(row.id, event.target.checked)}
                            />
                          </TableCell>
                          <TableCell className="font-medium">{row.schemaName}</TableCell>
                          <TableCell>
                            {editing ? (
                              <Input value={editDisplayName} onChange={(event) => setEditDisplayName(event.target.value)} />
                            ) : (
                              row.displayName || <span className="text-muted-foreground">-</span>
                            )}
                          </TableCell>
                          <TableCell className="max-w-[380px]">
                            {editing ? (
                              <Textarea
                                className="min-h-[70px]"
                                value={editDescription}
                                onChange={(event) => setEditDescription(event.target.value)}
                              />
                            ) : row.description ? (
                              <p className="line-clamp-3">{row.description}</p>
                            ) : (
                              <span className="text-muted-foreground">-</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1">
                              {(row.tags || []).length === 0 ? (
                                <span className="text-muted-foreground">-</span>
                              ) : (
                                row.tags.map((tag) => (
                                  <Badge variant="outline" key={`${row.id}-${tag}`}>
                                    {tag}
                                  </Badge>
                                ))
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant={row.hidden ? 'warning' : 'success'}>{row.hidden ? 'Yes' : 'No'}</Badge>
                          </TableCell>
                          <TableCell>
                            <Badge variant={row.dropped ? 'warning' : 'success'}>{row.dropped ? 'Yes' : 'No'}</Badge>
                          </TableCell>
                          <TableCell>{row.propertyCount}</TableCell>
                          <TableCell>
                            {editing ? (
                              <div className="flex gap-2">
                                <Button size="sm" onClick={() => saveInlineEdit(row)} disabled={busy}>
                                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                                  Save
                                </Button>
                                <Button size="sm" variant="outline" onClick={cancelInlineEdit} disabled={busy}>
                                  Cancel
                                </Button>
                              </div>
                            ) : (
                              <div className="flex gap-2">
                                <Button size="sm" variant="outline" onClick={() => startInlineEdit(row)} disabled={busy}>
                                  Edit
                                </Button>
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  onClick={() => deleteSingleRow(row)}
                                  disabled={busy}
                                  title={`Delete ${row.schemaName}`}
                                  aria-label={`Delete ${row.schemaName}`}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      {readmeOpen ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/45 p-4">
          <Card className="w-full max-w-2xl">
            <CardHeader className="flex flex-row items-start justify-between gap-3">
              <div>
                <CardTitle>How To Use This UI</CardTitle>
                <CardDescription>Quick guide for safe Lexicon management.</CardDescription>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setReadmeOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-slate-700">
              <ol className="list-decimal space-y-2 pl-5">
                <li>Use the top menu to switch between Events and User Properties.</li>
                <li>Use search and filters (hidden, dropped, tags) to narrow rows.</li>
                <li>Select rows with checkboxes for bulk operations (tags/hidden/dropped/delete).</li>
                <li>Use Edit in each row for display name and description only.</li>
                <li>Use the delete icon next to Edit to remove one row quickly.</li>
                <li>Every mutation creates a backup first. Restore from the left backup list if needed.</li>
                <li>Watch loading indicators and toasts to confirm action outcomes.</li>
              </ol>
            </CardContent>
          </Card>
        </div>
      ) : null}

      <div className="fixed right-4 top-4 z-50 space-y-2">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`flex min-w-[260px] items-center justify-between gap-3 rounded-md border bg-white px-3 py-2 text-sm shadow-md ${toast.variant === 'success' ? 'border-green-200' : toast.variant === 'warning' ? 'border-amber-300 bg-amber-50' : 'border-slate-200'}`}
          >
            <div className="flex items-center gap-2">
              {toast.variant === 'success' ? <CheckCircle2 className="h-4 w-4 text-green-600" /> : null}
              {toast.variant === 'warning' ? <AlertTriangle className="h-4 w-4 text-amber-700" /> : null}
              <span>{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

function pageLabel(page) {
  return page === 'user_properties' ? 'User Properties' : 'Events';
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

function isDropPermissionError(message) {
  const text = String(message || '').toLowerCase();
  return text.includes('drop_events_properties') || text.includes("does not have permission 'drop_events_properties'");
}

function formatErrorDetails(details) {
  if (!details) {
    return '';
  }

  if (typeof details === 'string') {
    return details;
  }

  if (Array.isArray(details)) {
    return details.map((item) => formatErrorDetails(item)).filter(Boolean).join(' | ');
  }

  if (typeof details === 'object') {
    if (typeof details.error === 'string' && details.error.trim()) {
      return details.error.trim();
    }

    const values = Object.values(details).map((value) => formatErrorDetails(value)).filter(Boolean);
    return values.join(' | ');
  }

  return '';
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const text = await response.text();

  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const baseMessage = parsed?.error || text || `Request failed (${response.status})`;
    const detailMessage = formatErrorDetails(parsed?.details);
    const combined = detailMessage && !String(baseMessage).includes(detailMessage)
      ? `${baseMessage} - ${detailMessage}`
      : baseMessage;
    throw new Error(combined);
  }

  return parsed || {};
}
