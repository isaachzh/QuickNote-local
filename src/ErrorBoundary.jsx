import React from 'react';

// Catches render-time crashes ABOVE the data layer so a bug shows a recover screen
// instead of a white page. This component has no access to the vault.
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('QuickNote render failed:', error?.name || 'Error');
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{
          position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', gap: 14, padding: 24,
          background: '#0a0a0a', color: '#fff', textAlign: 'center',
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}>
          <div style={{ fontSize: 42 }}>⚠️</div>
          <h2 style={{ margin: 0, fontSize: 20 }}>Something went wrong</h2>
          <p style={{ margin: 0, fontSize: 14, color: 'rgba(255,255,255,0.6)', maxWidth: 420, lineHeight: 1.5 }}>
            Saved notes remain encrypted in your local vault. Reloading may discard edits that have not finished saving.
          </p>
          <button onClick={() => window.location.reload()} style={{
            marginTop: 8, padding: '10px 22px', borderRadius: 10, border: 'none',
            background: '#3b6cff', color: '#fff', fontSize: 14, fontWeight: 600, cursor: 'pointer',
          }}>Reload</button>
        </div>
      );
    }
    return this.props.children;
  }
}
