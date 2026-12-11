import { createFileRoute, Link } from "@tanstack/react-router";
import { Trash2, Minus, Plus, ShoppingBag } from "lucide-react";
import { useCart, cartSubtotal } from "@/lib/cart-store";
import { computePromoDiscount } from "@/lib/promos.functions";
import { calculateShippingCost, SHIPPING_FREE_THRESHOLD_CENTS } from "@/lib/shipping";
import { LOYALTY_PROMO_CODE } from "@/lib/loyalty";
import { formatPrice } from "@/lib/format";
import { StorePoliciesNotice } from "@/components/shop/StorePoliciesNotice";
import { PromoCodeBox } from "@/components/shop/PromoCodeBox";

export const Route = createFileRoute("/cart")({
  head: () => ({
    meta: [
      { title: "Your Bag — Weekdayzz" },
      { name: "description", content: "Review your bag before checkout. 100% prepaid with a 3-day exchange policy." },
    ],
  }),
  component: CartPage,
});

function CartPage() {
  const { items, removeItem, updateQty, appliedPromo } = useCart();
  const subtotal = cartSubtotal(items);
  const isLoyaltyFree = appliedPromo?.code === LOYALTY_PROMO_CODE;
  const discountCents = computePromoDiscount(subtotal, appliedPromo);
  const shippingCost = isLoyaltyFree
    ? 0
    : calculateShippingCost({ country: "IN" }, subtotal);
  const finalTotal = Math.max(0, subtotal - discountCents + shippingCost);
  const amountForFreeShip = Math.max(0, SHIPPING_FREE_THRESHOLD_CENTS - subtotal);

  if (items.length === 0) {
    return (
      <div className="py-24 text-center">
        <ShoppingBag className="h-10 w-10 mx-auto mb-4 text-muted-foreground" />
        <h1 className="text-display text-4xl">Your bag is empty.</h1>
        <Link to="/shop" className="inline-block mt-8 bg-accent text-accent-foreground px-6 py-3 text-sm uppercase tracking-widest font-semibold">
          Shop the drops
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 py-12">
      <h1 className="text-display text-5xl mb-10">YOUR BAG</h1>
      <div className="grid lg:grid-cols-[1fr_340px] gap-12 items-start">
        <div className="space-y-10">
          <ul className="divide-y divide-border">
            {items.map((i) => (
              <li key={i.key} className="py-5 flex gap-4">
                <div className="w-24 h-28 bg-muted overflow-hidden flex-shrink-0">
                  <img src={i.image} alt={i.title} className="w-full h-full object-cover" />
                </div>
                <div className="flex-1">
                  <div className="flex justify-between items-start gap-2">
                    <h3 className="font-semibold">{i.title}</h3>
                    <div className="flex items-center gap-2">
                      {i.custom_design_id && (
                        <Link
                          to="/create"
                          search={{ designId: i.custom_design_id, cartKey: i.key }}
                          className="text-xs text-accent font-bold hover:underline"
                        >
                          Edit Design
                        </Link>
                      )}
                      <button onClick={() => removeItem(i.key)} className="text-muted-foreground hover:text-destructive"><Trash2 className="h-4 w-4" /></button>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground uppercase tracking-wider mt-1">Size {i.size}{i.custom_design_id && <span className="ml-2 text-accent font-semibold">Custom Print</span>}</p>
                  <div className="flex items-center justify-between mt-4">
                    <div className="flex items-center border border-border">
                      <button onClick={() => updateQty(i.key, i.quantity - 1)} className="p-1.5 hover:bg-secondary"><Minus className="h-3 w-3" /></button>
                      <span className="px-3 text-sm">{i.quantity}</span>
                      <button onClick={() => updateQty(i.key, i.quantity + 1)} className="p-1.5 hover:bg-secondary"><Plus className="h-3 w-3" /></button>
                    </div>
                    <span className="font-semibold">{formatPrice(i.unit_price_cents * i.quantity)}</span>
                  </div>
                </div>
              </li>
            ))}
          </ul>

          {/* Store Policies Table under items */}
          <StorePoliciesNotice />
        </div>

        <aside className="bg-card border border-border p-6 h-fit lg:sticky lg:top-24 space-y-4">
          <h2 className="text-xs uppercase tracking-widest text-muted-foreground">Summary</h2>
          <PromoCodeBox subtotalCents={subtotal} />
          <div className="space-y-2 border-t border-border pt-3">
            <div className="flex justify-between text-sm"><span>Subtotal</span><span className="font-semibold">{formatPrice(subtotal)}</span></div>
            {discountCents > 0 && appliedPromo && (
              <div className="flex justify-between text-sm text-emerald-700 font-semibold">
                <span>Promo ({appliedPromo.code})</span>
                <span>-{formatPrice(discountCents)}</span>
              </div>
            )}
            <div className="flex justify-between text-sm">
              <span>Shipping</span>
              <span className="font-semibold">
                {shippingCost === 0 ? (
                  <span className="text-emerald-700">FREE</span>
                ) : (
                  formatPrice(shippingCost)
                )}
              </span>
            </div>
            <div className="flex justify-between text-base font-bold border-t border-border pt-2">
              <span>Estimated Total</span>
              <span>{formatPrice(finalTotal)}</span>
            </div>
          </div>
          {!isLoyaltyFree && amountForFreeShip > 0 ? (
            <p className="text-xs text-muted-foreground">
              Add <strong>{formatPrice(amountForFreeShip)}</strong> more for <strong>FREE shipping</strong> (₹80 on ₹799–₹898, ₹120 below ₹799).
            </p>
          ) : (
            <p className="text-xs text-emerald-700 font-medium">
              Unlocked FREE shipping!
            </p>
          )}
          <Link to="/checkout" className="block w-full text-center bg-accent text-accent-foreground py-4 text-sm uppercase tracking-widest font-semibold hover:bg-accent/90 transition-colors">
            Proceed to Checkout
          </Link>
          <StorePoliciesNotice variant="compact" />
        </aside>
      </div>
    </div>
  );
}
