import React from 'react';

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('Error caught by boundary:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-red-50 to-orange-50 dark:from-slate-950 dark:to-slate-900 p-4">
          <div className="text-center max-w-md">
            <div className="text-6xl mb-4">⚠️</div>
            <h1 className="text-3xl font-bold text-gray-800 dark:text-slate-100 mb-2">Oops! Something went wrong</h1>
            <p className="text-gray-600 dark:text-slate-300 mb-6">
              We encountered an unexpected error. Please try refreshing the page or contact support if the problem persists.
            </p>
            <details className="bg-white dark:bg-slate-900 rounded-lg p-4 mb-6 text-left shadow-sm border border-gray-200 dark:border-slate-700">
              <summary className="cursor-pointer font-semibold text-gray-700 dark:text-slate-200 hover:text-red-600 dark:hover:text-red-400">
                Error details
              </summary>
              <pre className="mt-3 text-xs text-red-600 dark:text-red-400 overflow-auto max-h-40 bg-gray-50 dark:bg-slate-950 p-3 rounded">
                {this.state.error?.toString()}
              </pre>
            </details>
            <button
              onClick={() => window.location.href = '/'}
              className="bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white px-6 py-3 rounded-lg transition font-semibold"
            >
              Back to Home
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
