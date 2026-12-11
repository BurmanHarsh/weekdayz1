import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Tag, X, Loader2, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { useCart } from "@/lib/cart-store";
import { computePromoDiscount, validatePromoCode } from "@/lib/promos.functions";
import { formatPrice } from "@/lib/format";

export function PromoCodeBox({ subtotalCents }: { subtotalCents: number }) {
  const appliedPromo = useCart((s) => s.appliedPromo);
  const setAppliedPromo = useCart((s) => s.setAppliedPromo);
  const [codeInput, setCodeInput] = useState("");
  const validateFn = useServerFn(validatePromoCode);

  const applyMutation = useMutation({
    mutationFn: (rawCode: string) =>
      validateFn({ data: { code: rawCode, subtotal_cents: subtotalCents } }),
    onSuccess: (res) => {
      setAppliedPromo({
        code: res.code,
        discountType: res.discountType,
        discountValue: res.discountValue,
        minOrderValue: res.minOrderValue,
      });
      setCodeInput("");
      toast.success(`Promo "${res.code}" applied! You save ${formatPrice(res.discountCents)}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not apply promo code");
    },
  });

  const discountCents = computePromoDiscount(subtotalCents, appliedPromo);
  const minOrderCents = appliedPromo ? Math.round(appliedPromo.minOrderValue * 100) : 0;
  const needsMoreCents = appliedPromo ? Math.max(0, minOrderCents - subtotalCents) : 0;

  if (appliedPromo) {
    return (
      <div className="border border-border bg-secondary/40 p-3 rounded-lg space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2
              className={`h-4 w-4 shrink-0 ${
                discountCents > 0 ? "text-emerald-600" : "text-amber-600"
              }`}
            />
            <span className="font-mono text-xs font-bold uppercase tracking-wider truncate">
              {appliedPromo.code}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setAppliedPromo(null);
              toast.info("Promo code removed");
            }}
            className="text-muted-foreground hover:text-destructive p-1 transition-colors"
            aria-label="Remove promo code"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {discountCents > 0 ? (
          <p className="text-[11px] text-emerald-700 font-semibold">
            Saving {formatPrice(discountCents)} (
            {appliedPromo.discountType === "percent"
              ? `${Number(appliedPromo.discountValue.toFixed(2))}% OFF`
              : `₹${appliedPromo.discountValue} OFF`}
            )
          </p>
        ) : (
          <p className="text-[11px] text-amber-700 font-medium">
            Add {formatPrice(needsMoreCents)} more to meet the ₹
            {appliedPromo.minOrderValue.toLocaleString("en-IN")} minimum.
          </p>
        )}

        <p className="text-[10px] text-muted-foreground">
          Only one coupon can be applied at a time.
        </p>
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const trimmed = codeInput.trim();
        if (!trimmed) {
          toast.error("Enter a promo code");
          return;
        }
        applyMutation.mutate(trimmed);
      }}
      className="space-y-1.5"
    >
      <label className="text-[10px] uppercase tracking-widest text-muted-foreground font-bold flex items-center gap-1.5">
        <Tag className="h-3 w-3" /> Have a Promo Code?
      </label>
      <div className="flex gap-2">
        <input
          value={codeInput}
          onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
          placeholder="ENTER CODE"
          className="flex-1 min-w-0 bg-background border border-border px-3 py-2 text-xs font-mono font-bold uppercase tracking-wider focus:outline-none focus:border-accent"
        />
        <button
          type="submit"
          disabled={applyMutation.isPending || !codeInput.trim()}
          className="bg-foreground text-background px-4 py-2 text-xs font-bold uppercase tracking-widest hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0"
        >
          {applyMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Apply"}
        </button>
      </div>
    </form>
  );
}
