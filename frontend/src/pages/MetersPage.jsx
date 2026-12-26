import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { metersApi } from '../api/client';
import {
  MeterHeader,
  MeterFilters,
  MeterTable,
  MeterRow,
  MeterEditor,
  MeterRemoval,
} from '../components/MeterDirectory';

export default function MetersPage({ meters = [], archive = [], onDataChanged }) {
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [type, setType] = useState('all');
  const [editor, setEditor] = useState(null);
  const [removal, setRemoval] = useState(null);
  const archived = params.has('archive');
  const directory = archived ? archive : meters;
  const term = query.trim().toLowerCase();
  const filtered = directory.filter(
    (m) =>
      (type === 'all' || type === m.meter_type) &&
      [m.serial_number, m.location, m.owner_name].some((value) => value?.toLowerCase().includes(term))
  );
  const empty = filtered.length
    ? ''
    : directory.length
      ? 'Ничего не найдено'
      : archived
        ? 'Архив пуст'
        : 'Добавьте первый счётчик';

  function closeEditor() {
    setEditor(null);
    if (params.has('add')) {
      const next = new URLSearchParams(params);
      next.delete('add');
      setParams(next, { replace: true });
    }
  }

  async function save(payload) {
    if (editor?.meter) {
      const meter = editor.meter;
      await metersApi.update(meter.id, meter.readings_count > 0 ? { location: payload.location } : payload);
    } else await metersApi.create(payload);
    closeEditor();
    await onDataChanged?.();
  }

  async function remove() {
    const result = await metersApi.remove(removal.id);
    setRemoval(null);
    await onDataChanged?.();
    return result;
  }

  return (
    <>
      <MeterHeader
        archived={archived}
        archiveCount={archive.length}
        onAdd={() => setEditor({ meter: null })}
      />
      <section className="paper directory-panel">
        <MeterFilters query={query} onQuery={setQuery} type={type} onType={setType} />
        <MeterTable empty={empty}>
          {filtered.map((meter) => (
            <MeterRow
              key={meter.id}
              meter={meter}
              archived={archived}
              onEdit={(item) => setEditor({ meter: item })}
              onRemove={setRemoval}
            />
          ))}
        </MeterTable>
      </section>
      {!archived && (editor || params.has('add')) && (
        <MeterEditor meter={editor?.meter ?? null} onClose={closeEditor} onSave={save} />
      )}
      {!archived && removal && (
        <MeterRemoval meter={removal} onClose={() => setRemoval(null)} onConfirm={remove} />
      )}
    </>
  );
}
