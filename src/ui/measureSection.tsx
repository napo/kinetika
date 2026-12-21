// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * One collapsible workflow step of the Measure inspector.
 * The header always shows the step name, a plain-language subtitle
 * and a status summary, so collapsed steps still tell the user
 * where they are in the workflow.
 */

import type { ReactNode } from 'react';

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
  return (
    <section className="measure-step" aria-label={props.title}>
      <button
        type="button"
        className="measure-step-head"
        aria-expanded={props.open}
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
      {props.open && <div className="measure-step-body">{props.children}</div>}
    </section>
  );
}

export interface PanelSubsectionProps {
  title: string;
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
  return (
    <div className="panel-subsection">
      <button
        type="button"
        className="panel-subsection-head"
        aria-expanded={props.open}
        onClick={props.onToggle}
      >
        <span>{props.title}</span>
        <span aria-hidden="true">{props.open ? '▾' : '▸'}</span>
      </button>
      {props.open && <div className="panel-subsection-body">{props.children}</div>}
    </div>
  );
}
