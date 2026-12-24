'use client';

import { Component, type ReactNode } from 'react';
import { Button } from './button';

/** Keeps the page around a 3D scene usable when the scene cannot be shown. */
export class SceneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center"
      >
        <p className="max-w-sm text-sm text-ink-muted">
          The 3D view could not start. It needs WebGL: check that hardware acceleration is on in
          your browser’s settings, then try again.
        </p>
        <Button onClick={() => this.setState({ failed: false })}>Try again</Button>
      </div>
    );
  }
}
