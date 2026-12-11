export function MaintenanceScreen() {
  return (
    <div className="min-h-screen bg-[#FAF8F5] text-[#1a1a1a] flex items-center justify-center p-6">
      <main className="w-full max-w-lg bg-white border border-[#e4e4e2] px-8 py-10 text-center shadow-sm">
        <img src="/logo.png" alt="WEEKDAYZZ" className="h-14 w-auto mx-auto mb-5" />
        <span className="inline-block border border-[#1a1a1a] px-3 py-1 text-[11px] font-extrabold uppercase tracking-[0.2em] mb-5">
          Scheduled Maintenance
        </span>
        <h1 className="text-display text-3xl sm:text-4xl font-black uppercase tracking-tight leading-none mb-3">
          We&apos;ll Be Right Back
        </h1>
        <p className="text-sm text-[#6b6b6b] leading-relaxed max-w-md mx-auto mb-7">
          WEEKDAYZZ is currently undergoing scheduled maintenance and upgrades.
          We&apos;ll be back online shortly with faster browsing and fresh drops.
        </p>
        <div className="border-t border-[#e4e4e2] pt-6 text-xs text-[#6b6b6b]">
          <p>Need help with an existing order or bulk inquiry? Reach out to our team:</p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            <a
              href="mailto:weekdayzz01@gmail.com"
              className="inline-flex items-center justify-center bg-[#1a1a1a] text-white border border-[#1a1a1a] px-5 py-3 text-xs font-bold uppercase tracking-widest"
            >
              Email Support
            </a>
            <a
              href="tel:+919236150810"
              className="inline-flex items-center justify-center bg-white text-[#1a1a1a] border border-[#1a1a1a] px-5 py-3 text-xs font-bold uppercase tracking-widest"
            >
              +91 92361 50810
            </a>
          </div>
        </div>
      </main>
    </div>
  );
}
