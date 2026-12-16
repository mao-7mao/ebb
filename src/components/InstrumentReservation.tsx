import React, { useState, useEffect, useRef } from "react";
import { 
  Wrench, 
  ExternalLink, 
  RefreshCw, 
  QrCode, 
  Check, 
  Copy, 
  Info, 
  Maximize2,
  Minimize2,
  ChartNoAxesCombined,
  FlaskConical
} from "lucide-react";
import QRCodeLib from "qrcode";
import { EXTERNAL_LINKS } from "../config/externalLinks";

interface InstrumentReservationProps {
  onBackToHome?: () => void;
}

type InstrumentView = "booking" | "quotes" | "chemicalLoan";

export default function InstrumentReservation({ onBackToHome }: InstrumentReservationProps) {
  const [activeView, setActiveView] = useState<InstrumentView>("booking");
  const bookingUrl = EXTERNAL_LINKS.instrumentReservationScriptUrl;
  const quoteUrl = EXTERNAL_LINKS.externalInstrumentQuoteScriptUrl;
  const chemicalLoanUrl = EXTERNAL_LINKS.externalChemicalLoanScriptUrl;

  const isQuoteView = activeView === "quotes";
  const isChemicalLoanView = activeView === "chemicalLoan";
  const scriptUrl = isQuoteView
    ? quoteUrl
    : isChemicalLoanView
    ? chemicalLoanUrl
    : bookingUrl;

  const [iframeKey, setIframeKey] = useState<number>(Date.now());
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [showQrModal, setShowQrModal] = useState<boolean>(false);
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState<string>("");
  const [copied, setCopied] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Generate QR code for mobile quick scan
  useEffect(() => {
    QRCodeLib.toDataURL(scriptUrl, {
      width: 256,
      margin: 2,
      color: {
        dark: "#1b4372",
        light: "#ffffff",
      },
    })
      .then((url) => setQrCodeDataUrl(url))
      .catch((err) => console.error("QR Code Error:", err));
  }, [scriptUrl]);

  const handleRefreshIframe = () => {
    setIsLoading(true);
    setIframeKey(Date.now());
  };

  const handleCopyLink = () => {
    navigator.clipboard.writeText(scriptUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const toggleFullscreen = () => {
    setIsFullscreen(!isFullscreen);
  };

  const handleViewChange = (view: InstrumentView) => {
    if (view === activeView) return;
    setActiveView(view);
    setIsLoading(true);
    setIframeKey(Date.now());
  };

  const pageEyebrow = isChemicalLoanView
    ? "External Chemical Borrowing Log"
    : "Instrument & Equipment Booking";

  const pageTitle = isQuoteView
    ? "External Instrument Quote Statistics"
    : isChemicalLoanView
    ? "External Chemical Borrowing System"
    : "Instrument Reservation System";

  const pageSubtitle = isQuoteView
    ? "Track price quotations for instruments borrowed from external laboratories and facilities."
    : isChemicalLoanView
    ? "Log chemicals borrowed by external research groups, track quantities, and document regulated toxic chemical usage purposes (ZH/EN)."
    : "Online reservation and timetable scheduling for EBB lab analytical equipment, autoclaves, spectrophotometers, and bioreactors.";

  return (
    <div className={`space-y-6 transition-all ${isFullscreen ? "fixed inset-0 z-50 bg-[#f4f1ea] p-4 lg:p-6 overflow-y-auto" : ""}`}>
      {/* Header bar & controls */}
      <div className="bg-[#fdfdfc] border border-[#e5e5e0] rounded-sm p-5 md:p-6 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="p-1.5 rounded-sm bg-[#1b4372] text-white">
              {isChemicalLoanView ? <FlaskConical className="w-4 h-4" /> : <Wrench className="w-4 h-4" />}
            </span>
            <span className="text-xs font-bold text-[#8d734a] tracking-widest uppercase font-serif italic">
              {pageEyebrow}
            </span>
          </div>
          <h2 className="text-2xl md:text-3xl font-bold text-[#1a1a1a] font-serif flex items-center gap-2">
            {pageTitle}
          </h2>
          <p className="text-xs md:text-sm text-slate-500 max-w-xl font-sans">
            {pageSubtitle}
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* QR Code Share button */}
          <button
            type="button"
            onClick={() => setShowQrModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#f8f8f5] hover:bg-[#eae6dc] text-slate-700 border border-[#e5e5e0] rounded-sm text-xs font-bold transition shadow-xs"
            title="Scan QR Code on Mobile"
          >
            <QrCode className="w-4 h-4 text-[#1b4372]" />
            <span className="hidden sm:inline">Mobile QR</span>
          </button>

          {/* Refresh iframe button */}
          <button
            type="button"
            onClick={handleRefreshIframe}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#f8f8f5] hover:bg-[#eae6dc] text-slate-700 border border-[#e5e5e0] rounded-sm text-xs font-bold transition shadow-xs"
            title="Reload System"
          >
            <RefreshCw className={`w-4 h-4 text-[#1b4372] ${isLoading ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          {/* Toggle Fullscreen / Maximize */}
          <button
            type="button"
            onClick={toggleFullscreen}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#f8f8f5] hover:bg-[#eae6dc] text-slate-700 border border-[#e5e5e0] rounded-sm text-xs font-bold transition shadow-xs"
            title={isFullscreen ? "Exit Fullscreen" : "Fullscreen View"}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4 text-[#1b4372]" /> : <Maximize2 className="w-4 h-4 text-[#1b4372]" />}
            <span className="hidden sm:inline">{isFullscreen ? "Exit Fullscreen" : "Fullscreen"}</span>
          </button>

          {/* Open in new tab (Direct Apps Script Web App) */}
          <a
            href={scriptUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1b4372] hover:bg-[#102844] text-white rounded-sm text-xs font-bold uppercase tracking-wider shadow-sm transition active:scale-95"
          >
            <ExternalLink className="w-4 h-4" />
            <span>Open in New Tab</span>
          </a>
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <div className="bg-[#fdfdfc] border border-[#e5e5e0] rounded-sm p-2 shadow-sm grid grid-cols-1 sm:grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() => handleViewChange("booking")}
          className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-sm text-sm font-bold transition ${
            activeView === "booking" ? "bg-[#1b4372] text-white shadow-sm" : "bg-[#f8f8f5] text-slate-600 hover:bg-[#eae6dc]"
          }`}
        >
          <Wrench className="w-4 h-4" />
          Instrument Booking
        </button>
        <button
          type="button"
          onClick={() => handleViewChange("quotes")}
          className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-sm text-sm font-bold transition ${
            isQuoteView ? "bg-[#1b4372] text-white shadow-sm" : "bg-[#f8f8f5] text-slate-600 hover:bg-[#eae6dc]"
          }`}
        >
          <ChartNoAxesCombined className="w-4 h-4" />
          外借儀器報價統計
        </button>
        <button
          type="button"
          onClick={() => handleViewChange("chemicalLoan")}
          className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-sm text-sm font-bold transition ${
            isChemicalLoanView ? "bg-[#1b4372] text-white shadow-sm" : "bg-[#f8f8f5] text-slate-600 hover:bg-[#eae6dc]"
          }`}
        >
          <FlaskConical className="w-4 h-4" />
          藥品外借登記 / Chemical Loan
        </button>
      </div>

      {/* Main Iframe Display Container */}
      <div 
        ref={containerRef}
        className={`relative w-full rounded-sm overflow-hidden border border-[#e5e5e0] bg-[#fdfdfc] shadow-sm flex flex-col ${
          isFullscreen ? "h-[calc(100vh-130px)]" : "h-[760px] md:h-[840px]"
        }`}
      >
        {/* Loading overlay */}
        {isLoading && (
          <div className="absolute inset-0 bg-[#fdfdfc]/90 z-20 flex flex-col items-center justify-center gap-3 backdrop-blur-xs">
            <div className="w-10 h-10 border-3 border-[#1b4372]/20 border-t-[#1b4372] rounded-full animate-spin"></div>
            <p className="text-xs font-bold text-[#1b4372] font-serif">
              {isQuoteView
                ? "Loading External Instrument Quotes..."
                : isChemicalLoanView
                ? "Loading External Chemical Borrowing System..."
                : "Loading Instrument Reservation..."}
            </p>
            <p className="text-[11px] text-slate-400 font-mono">Connecting to Google Apps Script</p>
          </div>
        )}

        {/* Embedded Iframe */}
        <iframe
          key={iframeKey}
          src={scriptUrl}
          title={
            isQuoteView
              ? "EBB Lab External Instrument Quote Statistics"
              : isChemicalLoanView
              ? "EBB Lab External Chemical Borrowing System"
              : "EBB Lab Instrument Reservation"
          }
          className="w-full h-full border-0 rounded-sm flex-1"
          onLoad={() => setIsLoading(false)}
          allow="fullscreen; clipboard-read; clipboard-write; camera; microphone; geolocation"
        />

        {/* Sub-bar footer with quick notes */}
        <div className="p-3 bg-[#f8f8f5] border-t border-[#e5e5e0] text-xs text-slate-600 flex flex-col sm:flex-row items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[11px]">
            <Info className="w-3.5 h-3.5 text-[#1b4372] shrink-0" />
            <span>
              {isQuoteView
                ? "Quote data is synchronized from the linked Google Sheet. Please confirm rates with the providing facility before use."
                : isChemicalLoanView
                ? "外借藥品登記紀錄會直接同步至 Google 試算表；若借用品項為列管毒化物，請務必完整填寫用途說明以利法規查核。"
                : "Booking Notice: Please arrive on time and complete the equipment logbook after usage."}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopyLink}
              className="text-[11px] font-mono text-[#1b4372] hover:underline flex items-center gap-1 font-bold"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
              <span>
                {copied
                  ? "Link Copied"
                  : isQuoteView
                  ? "Copy Quote URL"
                  : isChemicalLoanView
                  ? "Copy Loan URL"
                  : "Copy Booking URL"}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* QR Code Modal for Mobile Quick Scan */}
      {showQrModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-[#fdfdfc] border border-[#e5e5e0] rounded-sm p-6 max-w-sm w-full shadow-xl space-y-4 text-center">
            <div className="flex items-center justify-between border-b border-[#e5e5e0] pb-3">
              <h3 className="text-base font-bold text-[#1b4372] font-serif flex items-center gap-2">
                <QrCode className="w-4 h-4 text-[#8d734a]" />
                {isQuoteView
                  ? "Scan Quote Statistics on Mobile"
                  : isChemicalLoanView
                  ? "Scan Chemical Loan Log on Mobile"
                  : "Scan to Book on Mobile"}
              </h3>
              <button
                type="button"
                onClick={() => setShowQrModal(false)}
                className="text-slate-400 hover:text-slate-700 text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <div className="p-4 bg-white rounded-sm border border-[#e5e5e0] inline-block shadow-inner">
              {qrCodeDataUrl ? (
                <img
                  src={qrCodeDataUrl}
                  alt="System QR Code"
                  className="w-48 h-48 mx-auto object-contain"
                />
              ) : (
                <div className="w-48 h-48 bg-slate-100 animate-pulse rounded-sm flex items-center justify-center text-xs text-slate-400">
                  Generating QR Code...
                </div>
              )}
            </div>

            <p className="text-xs text-slate-600 font-sans leading-relaxed">
              Scan this QR Code with your smartphone camera to access this page on mobile.
            </p>

            <div className="flex gap-2 justify-center pt-2">
              <button
                type="button"
                onClick={handleCopyLink}
                className="px-4 py-2 bg-[#f8f8f5] hover:bg-[#eae6dc] text-slate-700 border border-[#e5e5e0] rounded-sm text-xs font-bold flex items-center gap-1.5 transition"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5 text-[#1b4372]" />}
                <span>{copied ? "Copied" : "Copy URL"}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowQrModal(false)}
                className="px-4 py-2 bg-[#1b4372] hover:bg-[#102844] text-white rounded-sm text-xs font-bold transition"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
