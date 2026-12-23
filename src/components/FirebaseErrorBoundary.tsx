import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class FirebaseErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || 'حدث خطأ غير متوقع في الاتصال بقاعدة البيانات.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Application ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          dir="rtl"
          className="min-h-screen bg-[#060608] text-zinc-100 flex items-center justify-center p-6"
        >
          <div className="max-w-md w-full rounded-2xl border border-[#E50914]/40 bg-[#121218] p-6 text-center space-y-4">
            <h2 className="text-lg font-extrabold text-white">
              تعذر إكمال العملية السحابية
            </h2>
            <p className="text-xs text-zinc-400 leading-relaxed break-words">
              حدث خلل مؤقت أثناء مزامنة البيانات. يمكنك إعادة تحميل الصفحة للمتابعة.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-xl bg-[#E50914] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#FF1F2D]"
            >
              إعادة التحميل
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
