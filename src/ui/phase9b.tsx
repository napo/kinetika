// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Phase 9b panels: style presets, custom tools (list + editor with a
 * schematic mini-canvas preview), the KVA import report, and the
 * proxy transparency banner. State lives in App; these components
 * render and call back. All strings go through i18n.
 */

import { useEffect, useRef, useState } from 'react';
import {
  LINUX_CODEC_ADVICE,
  estimateProxy,
  formatApproxDuration,
  proxyProgressState,
  type HostPlatform,
} from '../core/engine';
import {
  MAX_CUSTOM_TOOL_POINTS,
  newCustomToolId,
  type CustomToolDef,
  type PlacedCustomTool,
} from '../core/customTools';
import type { KvaImport } from '../core/kva';
import type { StylePreset } from '../core/presets';
import { useI18n } from '../i18n';

const DURATION_OPTIONS = ['1', '3', '5', '10', 'always'] as const;

function DurationSelect({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  const { t } = useI18n();
  return (
    <label className="field">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {DURATION_OPTIONS.map((option) => (
          <option key={option} value={option}>
            {option === 'always'
              ? t('tools.durationAlways')
              : t('tools.durationSeconds', { seconds: option })}
          </option>
        ))}
      </select>
    </label>
  );
}

// ---------------------------------------------------------------------------
// Style presets
// ---------------------------------------------------------------------------

export interface PresetsPanelProps {
  presets: StylePreset[];
  onApply: (preset: StylePreset) => void;
  onSave: (name: string, labelPattern: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onExport: () => void;
  onImportFile: (file: File) => void;
}

export function PresetsPanel(props: PresetsPanelProps) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [labelPattern, setLabelPattern] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const importRef = useRef<HTMLInputElement>(null);

  return (
    <section className="group-box" aria-label={t('presets.title')}>
      <h3>{t('presets.title')}</h3>
      <p className="hint-text">{t('presets.hint')}</p>
      {props.presets.length === 0 ? (
        <p className="hint-text">{t('presets.empty')}</p>
      ) : (
        <ul className="preset-list">
          {props.presets.map((preset) => (
            <li key={preset.id}>
              <span
                className="annotation-dot"
                style={{ background: preset.color, opacity: preset.opacity }}
              />
              {renamingId === preset.id ? (
                <>
                  <input
                    type="text"
                    value={renameText}
                    aria-label={t('presets.rename')}
                    onChange={(e) => setRenameText(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      props.onRename(preset.id, renameText);
                      setRenamingId(null);
                    }}
                  >
                    OK
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="preset-apply"
                    title={t('presets.apply', { name: preset.name })}
                    onClick={() => props.onApply(preset)}
                  >
                    {preset.name}
                    <span className="track-meta">
                      {' '}
                      {preset.tool ? t(`tools.${preset.tool}`) : t('presets.styleOnly')}
                      {preset.labelPattern ? ` · ${preset.labelPattern}` : ''}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRenamingId(preset.id);
                      setRenameText(preset.name);
                    }}
                  >
                    {t('presets.rename')}
                  </button>
                  <button
                    type="button"
                    aria-label={t('presets.delete')}
                    onClick={() => props.onDelete(preset.id)}
                  >
                    ×
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="field-row">
        <input
          type="text"
          value={name}
          placeholder={t('presets.namePlaceholder')}
          aria-label={t('presets.namePlaceholder')}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          type="text"
          value={labelPattern}
          placeholder={t('presets.labelPlaceholder')}
          aria-label={t('presets.labelPlaceholder')}
          onChange={(e) => setLabelPattern(e.target.value)}
        />
        <button
          type="button"
          disabled={name.trim().length === 0}
          onClick={() => {
            props.onSave(name.trim(), labelPattern.trim());
            setName('');
            setLabelPattern('');
          }}
        >
          {t('presets.save')}
        </button>
      </div>
      <div className="field-row">
        <button type="button" onClick={props.onExport}>
          {t('presets.export')}
        </button>
        <button type="button" onClick={() => importRef.current?.click()}>
          {t('presets.import')}
        </button>
        <input
          ref={importRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) props.onImportFile(file);
            e.target.value = '';
          }}
        />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Custom tools
// ---------------------------------------------------------------------------

export interface CustomToolsPanelProps {
  definitions: CustomToolDef[];
  builtinIds: ReadonlySet<string>;
  activeDefId: string | null;
  placing: { nextName: string; done: number; total: number } | null;
  placedCount: number;
  selectedPlaced: PlacedCustomTool | null;
  durationOption: string;
  onDurationChange: (value: string) => void;
  onPlace: (definition: CustomToolDef) => void;
  onEdit: (definition: CustomToolDef | null) => void;
  onDeleteDef: (id: string) => void;
  onDeletePlaced: () => void;
  onExportCsv: () => void;
}

export function CustomToolsPanel(props: CustomToolsPanelProps) {
  const { t } = useI18n();
  return (
    <section className="group-box" aria-label={t('customTools.title')}>
      <h3>{t('customTools.title')}</h3>
      <p className="hint-text">{t('customTools.hint')}</p>
      <ul className="preset-list">
        {props.definitions.map((definition) => (
          <li key={definition.id}>
            <span
              className="annotation-dot"
              style={{ background: definition.color, opacity: definition.opacity }}
            />
            <button
              type="button"
              className={
                definition.id === props.activeDefId ? 'preset-apply active' : 'preset-apply'
              }
              onClick={() => props.onPlace(definition)}
            >
              {definition.name}
              <span className="track-meta">
                {' '}
                {definition.points.map((p) => p.name).join(' · ')}
              </span>
            </button>
            <button type="button" onClick={() => props.onEdit(definition)}>
              {t('customTools.edit')}
            </button>
            {!props.builtinIds.has(definition.id) && (
              <button
                type="button"
                aria-label={t('customTools.deleteDef')}
                onClick={() => props.onDeleteDef(definition.id)}
              >
                ×
              </button>
            )}
          </li>
        ))}
      </ul>
      {props.placing && (
        <p className="notice-inline">
          {t('customTools.placing', {
            next: props.placing.nextName,
            done: props.placing.done,
            total: props.placing.total,
          })}
        </p>
      )}
      <div className="field-row">
        <DurationSelect
          value={props.durationOption}
          onChange={props.onDurationChange}
          label={t('customTools.visibility')}
        />
        <button type="button" onClick={() => props.onEdit(null)}>
          {t('customTools.new')}
        </button>
      </div>
      <p className="hint-text">
        {t('customTools.placed', { count: props.placedCount })}
      </p>
      {props.selectedPlaced && (
        <div className="field-row">
          <span>
            {t('customTools.selected')}: {props.selectedPlaced.definition.name}
          </span>
          <button type="button" onClick={props.onDeletePlaced}>
            {t('customTools.deletePlaced')}
          </button>
        </div>
      )}
      <div className="field-row">
        <button type="button" onClick={props.onExportCsv}>
          {t('customTools.exportCsv')}
        </button>
      </div>
    </section>
  );
}

/** Schematic preview: points spread out, segments and angles drawn. */
function CustomToolPreview({ definition }: { definition: CustomToolDef }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 260;
    const height = 120;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#0b0e11';
    ctx.fillRect(0, 0, width, height);
    const count = Math.max(2, definition.points.length);
    const positions = new Map<string, { x: number; y: number }>();
    definition.points.forEach((point, index) => {
      positions.set(point.id, {
        x: 30 + (index * (width - 60)) / (count - 1),
        y: index % 2 === 0 ? height * 0.68 : height * 0.3,
      });
    });
    ctx.strokeStyle = definition.color;
    ctx.lineWidth = definition.lineWidth;
    ctx.lineCap = 'round';
    for (const segment of definition.segments) {
      const from = positions.get(segment.fromId);
      const to = positions.get(segment.toId);
      if (!from || !to) continue;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
    ctx.setLineDash([4, 3]);
    for (const angle of definition.angles) {
      const vertex = positions.get(angle.vertexId);
      const a = positions.get(angle.armAId);
      const b = positions.get(angle.armBId);
      if (!vertex || !a || !b) continue;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(vertex.x, vertex.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const point of definition.points) {
      const pos = positions.get(point.id);
      if (!pos) continue;
      ctx.fillStyle = definition.color;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e8edf2';
      ctx.fillText(point.name, pos.x, pos.y - 9);
    }
  }, [definition]);
  return <canvas ref={canvasRef} className="custom-tool-preview" aria-hidden="true" />;
}

export interface CustomToolEditorProps {
  /** Definition to edit as a copy; null creates a new tool. */
  initial: CustomToolDef | null;
  onSave: (definition: CustomToolDef) => void;
  onCancel: () => void;
}

export function CustomToolEditor({ initial, onSave, onCancel }: CustomToolEditorProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<CustomToolDef>(() =>
    initial
      ? { ...initial, id: newCustomToolId('tool') }
      : {
          id: newCustomToolId('tool'),
          name: '',
          points: [
            { id: 'p1', name: 'A' },
            { id: 'p2', name: 'B' },
            { id: 'p3', name: 'C' },
          ],
          segments: [{ fromId: 'p1', toId: 'p2' }],
          angles: [{ vertexId: 'p2', armAId: 'p1', armBId: 'p3' }],
          color: '#40c4ff',
          lineWidth: 2.5,
          opacity: 1,
        },
  );
  const valid =
    draft.name.trim().length > 0 &&
    draft.points.length >= 2 &&
    draft.points.every((p) => p.name.trim().length > 0);

  const pointSelect = (
    value: string,
    onChange: (id: string) => void,
    label: string,
  ) => (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {draft.points.map((point) => (
        <option key={point.id} value={point.id}>
          {point.name || point.id}
        </option>
      ))}
    </select>
  );

  return (
    <div className="palette-backdrop" role="dialog" aria-label={t('customTools.editorTitle')}>
      <div className="palette custom-tool-editor">
        <h3>{t('customTools.editorTitle')}</h3>
        <CustomToolPreview definition={draft} />
        <div className="field-row">
          <label className="field">
            {t('customTools.name')}
            <input
              type="text"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label className="field">
            {t('tools.color')}
            <input
              type="color"
              value={draft.color}
              onChange={(e) => setDraft({ ...draft, color: e.target.value })}
            />
          </label>
        </div>
        <h4>{t('customTools.points')}</h4>
        {draft.points.map((point, index) => (
          <div className="field-row" key={point.id}>
            <span>{index + 1}.</span>
            <input
              type="text"
              value={point.name}
              aria-label={`${t('customTools.points')} ${index + 1}`}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  points: draft.points.map((p) =>
                    p.id === point.id ? { ...p, name: e.target.value } : p,
                  ),
                })
              }
            />
            <button
              type="button"
              disabled={draft.points.length <= 2}
              aria-label={t('customTools.removePoint')}
              onClick={() =>
                setDraft({
                  ...draft,
                  points: draft.points.filter((p) => p.id !== point.id),
                  segments: draft.segments.filter(
                    (s) => s.fromId !== point.id && s.toId !== point.id,
                  ),
                  angles: draft.angles.filter(
                    (a) =>
                      a.vertexId !== point.id &&
                      a.armAId !== point.id &&
                      a.armBId !== point.id,
                  ),
                })
              }
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          disabled={draft.points.length >= MAX_CUSTOM_TOOL_POINTS}
          onClick={() => {
            const id = `p${Date.now().toString(36)}${draft.points.length}`;
            setDraft({
              ...draft,
              points: [
                ...draft.points,
                { id, name: String.fromCharCode(65 + draft.points.length) },
              ],
            });
          }}
        >
          {t('customTools.addPoint')}
        </button>
        <h4>{t('customTools.segments')}</h4>
        {draft.segments.map((segment, index) => (
          <div className="field-row" key={index}>
            {pointSelect(
              segment.fromId,
              (id) =>
                setDraft({
                  ...draft,
                  segments: draft.segments.map((s, i) =>
                    i === index ? { ...s, fromId: id } : s,
                  ),
                }),
              t('customTools.segments'),
            )}
            <span>–</span>
            {pointSelect(
              segment.toId,
              (id) =>
                setDraft({
                  ...draft,
                  segments: draft.segments.map((s, i) =>
                    i === index ? { ...s, toId: id } : s,
                  ),
                }),
              t('customTools.segments'),
            )}
            <button
              type="button"
              aria-label={t('customTools.remove')}
              onClick={() =>
                setDraft({
                  ...draft,
                  segments: draft.segments.filter((_, i) => i !== index),
                })
              }
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() =>
            setDraft({
              ...draft,
              segments: [
                ...draft.segments,
                {
                  fromId: (draft.points[0] as { id: string }).id,
                  toId: (draft.points[1] as { id: string }).id,
                },
              ],
            })
          }
        >
          {t('customTools.addSegment')}
        </button>
        <h4>{t('customTools.angles')}</h4>
        {draft.angles.map((angle, index) => (
          <div className="field-row" key={index}>
            {pointSelect(
              angle.armAId,
              (id) =>
                setDraft({
                  ...draft,
                  angles: draft.angles.map((a, i) =>
                    i === index ? { ...a, armAId: id } : a,
                  ),
                }),
              t('customTools.angles'),
            )}
            <span>∠</span>
            {pointSelect(
              angle.vertexId,
              (id) =>
                setDraft({
                  ...draft,
                  angles: draft.angles.map((a, i) =>
                    i === index ? { ...a, vertexId: id } : a,
                  ),
                }),
              t('customTools.angles'),
            )}
            <span>–</span>
            {pointSelect(
              angle.armBId,
              (id) =>
                setDraft({
                  ...draft,
                  angles: draft.angles.map((a, i) =>
                    i === index ? { ...a, armBId: id } : a,
                  ),
                }),
              t('customTools.angles'),
            )}
            <button
              type="button"
              aria-label={t('customTools.remove')}
              onClick={() =>
                setDraft({
                  ...draft,
                  angles: draft.angles.filter((_, i) => i !== index),
                })
              }
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          disabled={draft.points.length < 3}
          onClick={() =>
            setDraft({
              ...draft,
              angles: [
                ...draft.angles,
                {
                  armAId: (draft.points[0] as { id: string }).id,
                  vertexId: (draft.points[1] as { id: string }).id,
                  armBId: (draft.points[2] as { id: string }).id,
                },
              ],
            })
          }
        >
          {t('customTools.addAngle')}
        </button>
        {!valid && <p className="hint-text">{t('customTools.invalid')}</p>}
        <div className="field-row">
          <button
            type="button"
            disabled={!valid}
            onClick={() => onSave({ ...draft, name: draft.name.trim() })}
          >
            {t('customTools.save')}
          </button>
          <button type="button" onClick={onCancel}>
            {t('customTools.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// KVA import report
// ---------------------------------------------------------------------------

export interface KvaReportProps {
  result: KvaImport;
  fileName: string;
  onMerge: () => void;
  onReplace: () => void;
  onCancel: () => void;
}

export function KvaReport({ result, fileName, onMerge, onReplace, onCancel }: KvaReportProps) {
  const { t } = useI18n();
  const importedEntries = Object.entries(result.imported).sort((a, b) =>
    a[0].localeCompare(b[0]),
  );
  return (
    <div className="palette-backdrop" role="dialog" aria-label={t('kva.reportTitle')}>
      <div className="palette kva-report">
        <h3>{t('kva.reportTitle')}</h3>
        <p className="hint-text">
          {t('kva.source', {
            file: fileName,
            version: result.formatVersion || '?',
            width: result.imageWidth,
            height: result.imageHeight,
          })}
        </p>
        <h4>{t('kva.imported')}</h4>
        <ul className="kva-list">
          {importedEntries.map(([type, count]) => (
            <li key={type}>
              {type}: {count}
            </li>
          ))}
        </ul>
        <h4>{t('kva.skipped')}</h4>
        {result.skipped.length === 0 ? (
          <p className="hint-text">{t('kva.noneSkipped')}</p>
        ) : (
          <ul className="kva-list">
            {result.skipped.map((item) => (
              <li key={`${item.type}-${item.reason}`}>
                {item.type} ×{item.count} — {t(`kva.reason.${item.reason}`)}
              </li>
            ))}
          </ul>
        )}
        <div className="field-row">
          <button type="button" onClick={onMerge}>
            {t('kva.merge')}
          </button>
          <button type="button" onClick={onReplace}>
            {t('kva.replace')}
          </button>
          <button type="button" onClick={onCancel}>
            {t('kva.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Proxy transparency banner
// ---------------------------------------------------------------------------

export interface ProxyBannerProps {
  platform: HostPlatform;
  durationSec: number;
  fps: number;
  busy: boolean;
  percent: number;
  elapsedSec: number;
  /** Seconds being encoded (quick range or full duration). */
  encodeSec: number;
  quickSec: number;
  showQuick: boolean;
  /** False on the web, where no FFmpeg engine can build a proxy. */
  canCreate: boolean;
  onCreateFull: () => void;
  onCreateQuick: () => void;
  onCancel: () => void;
  onCopyCommand: (command: string) => void;
}

export function ProxyBanner(props: ProxyBannerProps) {
  const { t } = useI18n();
  const estimate = estimateProxy(props.durationSec, props.fps);
  const progress = proxyProgressState(props.percent, props.encodeSec, props.elapsedSec);
  return (
    <section className="proxy-banner" role="alert" aria-label={t('proxy.bannerTitle')}>
      <h3>{t('proxy.bannerTitle')}</h3>
      <p>{t('proxy.bannerWhy')}</p>
      <p>{t('proxy.bannerWhat')}</p>
      <p>{t('proxy.bannerStills')}</p>
      {props.showQuick && !props.busy && (
        <p>
          {t('proxy.bannerEstimate', {
            duration: formatApproxDuration(props.durationSec),
            estimate: formatApproxDuration(estimate.wallSec),
            quick: formatApproxDuration(props.quickSec),
          })}
        </p>
      )}
      {props.busy ? (
        <div className="field-row">
          <span className="proxy-progress" aria-label={t('proxy.progressLabel')}>
            <span style={{ width: `${Math.round(props.percent)}%` }} />
          </span>
          <span>
            {progress.etaSec === null
              ? t('proxy.progressNoEta', {
                  percent: Math.round(props.percent),
                  processed: formatApproxDuration(progress.processedSec),
                  total: formatApproxDuration(props.encodeSec),
                  elapsed: formatApproxDuration(props.elapsedSec),
                })
              : t('proxy.progressDetail', {
                  percent: Math.round(props.percent),
                  processed: formatApproxDuration(progress.processedSec),
                  total: formatApproxDuration(props.encodeSec),
                  elapsed: formatApproxDuration(props.elapsedSec),
                  eta: formatApproxDuration(progress.etaSec),
                })}
          </span>
          <button type="button" onClick={props.onCancel}>
            {t('proxy.cancel')}
          </button>
        </div>
      ) : props.canCreate ? (
        <div className="field-row">
          {props.showQuick && (
            <button type="button" onClick={props.onCreateQuick}>
              {t('proxy.createQuick', { quick: formatApproxDuration(props.quickSec) })}
            </button>
          )}
          <button type="button" onClick={props.onCreateFull}>
            {props.showQuick ? t('proxy.createFull') : t('proxy.create')}
          </button>
        </div>
      ) : null}
      {props.platform === 'linux' && (
        <div className="proxy-linux">
          <h4>{t('proxy.linuxTitle')}</h4>
          <p>{t('proxy.linuxBody')}</p>
          <ul className="kva-list">
            {LINUX_CODEC_ADVICE.map((advice) => (
              <li key={advice.distro}>
                <span>{t(`proxy.distro.${advice.distro}`)}: </span>
                <code>{advice.command}</code>{' '}
                <button type="button" onClick={() => props.onCopyCommand(advice.command)}>
                  {t('proxy.copyCommand')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
