// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * One collapsible workflow step of the Measure inspector.
 * The header always shows the step name, a plain-language subtitle
 * and a status summary, so collapsed steps still tell the user
 * where they are in the workflow.
 */

import { useId, type ReactNode } from 'react';

export interface MeasureSectionProps {
  title: string;
  subtitle: string;
  /** Status summary, shown in the header open or closed. */
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}

export function MeasureSection(props: MeasureSectionProps) {
  const bodyId = useId();
  return (
    <section className={props.open ? 'measure-step open' : 'measure-step'} aria-label={props.title}>
      <button
        type="button"
        className="measure-step-head"
        aria-expanded={props.open}
        aria-controls={bodyId}
        onClick={props.onToggle}
      >
        <span className="measure-step-text">
          <span className="measure-step-title">{props.title}</span>
          <span className="measure-step-sub">{props.subtitle}</span>
          <span className="measure-step-summary">{props.summary}</span>
        </span>
        <span className="measure-step-chevron" aria-hidden="true">
          {props.open ? '▾' : '▸'}
        </span>
      </button>
      {props.open && <div className="measure-step-body" id={bodyId}>{props.children}</div>}
    </section>
  );
}

export interface PanelSubsectionProps {
  title: string;
  /** Current values, shown under the title so a collapsed group
   * still tells the user which defaults will be used. */
  summary?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}

/**
 * Collapsible group inside a Measure section (detection Method /
 * Parameters / Results), so opening a section no longer means
 * scrolling through every control it owns.
 */
export function PanelSubsection(props: PanelSubsectionProps) {
  const bodyId = useId();
  return (
    <div className={props.open ? 'panel-subsection open' : 'panel-subsection'}>
      <button
        type="button"
        className="panel-subsection-head"
        aria-expanded={props.open}
        aria-controls={bodyId}
        onClick={props.onToggle}
      >
        <span className="measure-step-text">
          <span>{props.title}</span>
          {props.summary && <span className="panel-subsection-summary">{props.summary}</span>}
        </span>
        <span className="measure-step-chevron" aria-hidden="true">{props.open ? '▾' : '▸'}</span>
      </button>
      {props.open && <div className="panel-subsection-body" id={bodyId}>{props.children}</div>}
    </div>
  );
}
