import React from "react";
import { AlertCircle, RotateCcw } from "lucide-react";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || "Error inesperado al renderizar la interfaz.",
    };
  }

  componentDidCatch(error: Error) {
    console.error("UI ErrorBoundary caught:", error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="max-w-xl mx-auto my-12 rounded-xl border border-red-900/60 bg-[#111114] p-6 text-center space-y-4">
          <div className="mx-auto w-10 h-10 rounded-lg border border-red-900/60 bg-red-950/40 flex items-center justify-center">
            <AlertCircle size={20} className="text-red-400" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-zinc-100">
              {this.props.fallbackTitle || "No se pudo cargar esta sección"}
            </h2>
            <p className="text-xs text-zinc-400 break-words">{this.state.message}</p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-1">
            {this.props.onReset && (
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, message: "" });
                  this.props.onReset?.();
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-zinc-700 hover:border-zinc-500 text-xs font-medium text-zinc-200 transition-colors cursor-pointer"
              >
                Volver al inicio
              </button>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] text-[#09090B] text-xs font-semibold transition-colors cursor-pointer"
            >
              <RotateCcw size={13} />
              Recargar página
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
