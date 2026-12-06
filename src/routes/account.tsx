import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { LogOut, Package, Heart, Sparkles, ChevronRight, ShoppingBag, RotateCcw, X, Clock } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { myOrders } from "@/lib/orders.functions";
import { myExchangeRequests, requestOrderExchange } from "@/lib/exchanges.functions";
import {
  EXCHANGE_REASONS,
  getExchangeEligibility,
  type ExchangeReason,
  type ExchangeRequestRecord,
} from "@/lib/exchange-policy";
import { myWishlist } from "@/lib/wishlist.functions";
import { myDesigns } from "@/lib/designs.functions";
import { formatPrice } from "@/lib/format";
import { useCart } from "@/lib/cart-store";
import { ProductCard } from "@/components/shop/ProductCard";
import { LoyaltyStampCard } from "@/components/site/LoyaltyStampCard";

type Tab = "orders" | "wishlist" | "designs";

export const Route = createFileRoute("/account")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } => {
    const tabStr = typeof search.tab === "string" ? search.tab : undefined;
    return {
      tab: tabStr === "wishlist" || tabStr === "designs" || tabStr === "orders" ? tabStr : undefined,
    };
  },
  head: () => ({
    meta: [
      { title: "Account — WEEKDAYZZ" },
      { name: "description", content: "Your WEEKDAYZZ account, orders, and saved designs." },
    ],
  }),
  component: AccountPage,
});

function DesignImage({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { data, error } = await supabase.storage
          .from("user-graphics")
          .createSignedUrl(path, 60 * 60);
        if (error) throw error;
        if (active && data) setUrl(data.signedUrl);
      } catch (err) {
        console.error("Failed to load signed URL for design:", err);
      }
    }
    load();
    return () => { active = false; };
  }, [path]);

  if (!url) {
    return <div className="w-full h-full bg-muted flex items-center justify-center text-[10px] text-muted-foreground">Loading...</div>;
  }

  return <img src={url} alt="Saved design" className="w-full h-full object-cover" />;
}

function AccountPage() {
  const { user, loading, isAdmin } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const addItem = useCart((s) => s.addItem);
  const { tab: searchTab } = Route.useSearch();
  const [activeTab, setActiveTab] = useState<Tab>(searchTab ?? "orders");
  const [exchangeOrder, setExchangeOrder] = useState<any | null>(null);

  useEffect(() => {
    if (searchTab) {
      setActiveTab(searchTab);
    }
  }, [searchTab]);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: "/auth" });
    } else if (isAdmin) {
      navigate({ to: "/admin" });
    }
  }, [loading, user, isAdmin, navigate]);

  const { data: orders } = useQuery({
    queryKey: ["my-orders", user?.id],
    queryFn: () => myOrders(),
    enabled: Boolean(user),
  });

  const myExchangesFn = useServerFn(myExchangeRequests);
  const { data: exchanges = [] } = useQuery({
    queryKey: ["my-exchanges", user?.id],
    queryFn: () => myExchangesFn(),
    enabled: Boolean(user),
  });

  const exchangeByOrderId = useMemo(() => {
    const map = new Map<string, ExchangeRequestRecord>();
    for (const ex of exchanges) {
      map.set(ex.order_id, ex);
    }
    return map;
  }, [exchanges]);

  const { data: wishlist } = useQuery({
    queryKey: ["wishlist", user?.id],
    queryFn: () => myWishlist(),
    enabled: Boolean(user),
  });

  const { data: designs } = useQuery({
    queryKey: ["my-designs", user?.id],
    queryFn: () => myDesigns(),
    enabled: Boolean(user),
  });

  if (!user) return null;

  async function signOut() {
    await supabase.auth.signOut();
    toast.success("Signed out");
    navigate({ to: "/" });
  }

  const tabs: { id: Tab; label: string; icon: React.ReactNode; count?: number }[] = [
    { id: "orders", label: "Orders", icon: <Package className="h-4 w-4" />, count: orders?.length },
    { id: "wishlist", label: "Wishlist", icon: <Heart className="h-4 w-4" />, count: wishlist?.length },
    { id: "designs", label: "Saved Designs", icon: <Sparkles className="h-4 w-4" />, count: designs?.length },
  ];

  return (
    <div className="min-h-screen bg-background">
      {/* Profile Header */}
      <div className="border-b border-border bg-card">
        <div className="mx-auto max-w-5xl px-4 sm:px-6 py-10">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6">
            <div className="flex items-center gap-5">
              <div className="h-16 w-16 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center">
                <span className="text-2xl font-black text-primary uppercase">
                  {user.email?.charAt(0)}
                </span>
              </div>
              <div>
                <span className="text-xs uppercase tracking-[0.3em] text-primary font-semibold">Account</span>
                <h1 className="text-display text-3xl sm:text-4xl mt-0.5 font-black">
                  Hi, {user.email?.split("@")[0]} 👋
                </h1>
                <p className="text-xs text-muted-foreground mt-0.5">{user.email}</p>
              </div>
            </div>
            <div className="flex gap-3 flex-wrap">
              {isAdmin && (
                <Link
                  to="/admin"
                  className="inline-flex items-center gap-2 border border-primary text-primary px-4 py-2 text-xs uppercase tracking-widest font-semibold hover:bg-primary hover:text-primary-foreground transition-colors"
                >
                  Admin Panel
                </Link>
              )}
              <button
                onClick={signOut}
                className="inline-flex items-center gap-2 border border-border px-4 py-2 text-xs uppercase tracking-widest hover:border-foreground transition-colors"
              >
                <LogOut className="h-3.5 w-3.5" /> Sign out
              </button>
            </div>
          </div>

          {/* Stats row */}
          <div className="mt-8 grid grid-cols-3 gap-4">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex flex-col items-center gap-1.5 p-4 border transition-all ${
                  activeTab === tab.id
                    ? "bg-foreground/8 border-foreground text-foreground"
                    : "border-border hover:border-foreground/30 text-muted-foreground"
                }`}
              >
                {tab.icon}
                <span className="text-2xl font-black">{tab.count ?? 0}</span>
                <span className="text-[10px] uppercase tracking-widest font-semibold">{tab.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Loyalty Stamp Card */}
      <div className="mx-auto max-w-5xl px-4 sm:px-6 pt-8">
        <LoyaltyStampCard orderCount={orders?.length ?? 0} />
      </div>

      {/* Tab Bar */}
      <div className="border-b border-border bg-background sticky top-0 z-10">
        <div className="mx-auto max-w-5xl px-4 sm:px-6">
          <div className="flex">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 px-5 py-4 text-xs uppercase tracking-widest font-semibold border-b-2 transition-all ${
                  activeTab === tab.id
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {tab.icon}
                <span className="hidden sm:inline">{tab.label}</span>
                {(tab.count ?? 0) > 0 && (
                  <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold ${
                    activeTab === tab.id ? "bg-primary text-primary-foreground" : "bg-secondary"
                  }`}>
                    {tab.count}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Tab Content */}
      <div className="mx-auto max-w-5xl px-4 sm:px-6 py-10">

        {/* ── Orders Tab ── */}
        {activeTab === "orders" && (
          <div>
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-display text-2xl font-black">Your Orders</h2>
              <Link to="/shop" className="inline-flex items-center gap-1 text-xs uppercase tracking-widest text-primary font-semibold hover:underline">
                <ShoppingBag className="h-3.5 w-3.5" /> Shop more
              </Link>
            </div>
            {!orders?.length ? (
              <div className="rounded-2xl border border-dashed border-border p-16 text-center bg-card">
                <Package className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <p className="text-lg font-semibold">No orders yet</p>
                <p className="text-sm text-muted-foreground mt-1">Your order history will appear here.</p>
                <Link to="/shop" className="inline-flex items-center gap-2 mt-6 bg-primary text-primary-foreground px-6 py-3 text-xs uppercase tracking-widest font-bold rounded-lg hover:opacity-90 transition-opacity">
                  Start Shopping <ChevronRight className="h-4 w-4" />
                </Link>
              </div>
            ) : (
              <ul className="space-y-3">
                {orders.map((o: any) => {
                  const firstItem = o.order_items?.[0];
                  const productImage = firstItem?.image_snapshot;
                  const productSlug = firstItem?.product_slug;
                  const productTitle = firstItem?.title_snapshot;
                  const itemCount = o.order_items?.length ?? 0;
                  const exchange = exchangeByOrderId.get(o.id) ?? null;
                  const eligibility = getExchangeEligibility(o, exchange);

                  const headerRow = (
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-center gap-4">
                        <div className="h-12 w-12 rounded-lg overflow-hidden flex-shrink-0 border border-border bg-muted">
                          {productImage ? (
                            <img src={productImage} alt={productTitle ?? "Product"} className="h-full w-full object-cover" />
                          ) : (
                            <div className="h-full w-full flex items-center justify-center">
                              <Package className="h-5 w-5 text-muted-foreground" />
                            </div>
                          )}
                        </div>
                        <div>
                          {productTitle && (
                            <p className="text-sm font-semibold leading-snug line-clamp-1">{productTitle}</p>
                          )}
                          <p className="text-xs font-bold tracking-wide text-muted-foreground">
                            #{o.id.slice(0, 8).toUpperCase()}
                            {itemCount > 1 && <span className="ml-1.5 text-foreground/60">+{itemCount - 1} more</span>}
                          </p>
                          <p className="text-[11px] text-muted-foreground uppercase tracking-wider mt-0.5">
                            {new Date(o.created_at).toLocaleDateString()} · {o.fulfillment_status}
                          </p>
                        </div>
                      </div>
                      <div className="text-right flex-shrink-0">
                        <p className="font-bold">{formatPrice(o.total_cents)}</p>
                        <span className={`inline-block mt-1 text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full ${
                          o.payment_status === "paid"
                            ? "bg-green-100 text-green-700"
                            : "bg-yellow-100 text-yellow-700"
                        }`}>
                          {o.payment_status}
                        </span>
                      </div>
                    </div>
                  );

                  return (
                    <li key={o.id} className="bg-card border border-border rounded-xl p-5 hover:border-primary/30 transition-colors space-y-3">
                      {productSlug ? (
                        <Link to="/product/$slug" params={{ slug: productSlug }} className="block">
                          {headerRow}
                        </Link>
                      ) : (
                        headerRow
                      )}

                      {/* 3-Day Exchange Status / Action Bar */}
                      {(exchange || o.fulfillment_status === "delivered") && (
                        <div className="pt-3 border-t border-border/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                          {exchange ? (
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                                  exchange.status === "completed"
                                    ? "bg-emerald-500/15 text-emerald-700"
                                    : exchange.status === "rejected"
                                    ? "bg-destructive/15 text-destructive"
                                    : "bg-amber-500/15 text-amber-700"
                                }`}>
                                  <RotateCcw className="h-3 w-3" />
                                  Exchange: {exchange.status.replace(/_/g, " ")}
                                </span>
                                <span className="text-muted-foreground text-[11px]">
                                  Size {exchange.current_size || "—"} → <strong>{exchange.requested_size}</strong>
                                  {exchange.requested_color ? ` · ${exchange.requested_color}` : ""}
                                </span>
                              </div>
                              {exchange.exchange_tracking_number && (
                                <p className="text-[11px] text-muted-foreground">
                                  Exchange Tracking: <span className="font-mono font-semibold text-foreground">{exchange.exchange_tracking_number}</span>
                                </p>
                              )}
                              {exchange.admin_note && (
                                <p className="text-[11px] text-muted-foreground">Note: {exchange.admin_note}</p>
                              )}
                            </div>
                          ) : eligibility.eligible ? (
                            <>
                              <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-700 font-semibold">
                                <Clock className="h-3.5 w-3.5" />
                                3-Day Exchange Window: {eligibility.daysRemaining} {eligibility.daysRemaining === 1 ? "day" : "days"} left
                              </span>
                              <button
                                type="button"
                                onClick={() => setExchangeOrder(o)}
                                className="inline-flex items-center gap-1.5 border border-foreground bg-foreground text-background px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider hover:opacity-90 transition-opacity"
                              >
                                <RotateCcw className="h-3 w-3" /> Request 3-Day Exchange
                              </button>
                            </>
                          ) : (
                            <div className="w-full flex items-center justify-between text-[11px] text-muted-foreground">
                              <span>{eligibility.reason}</span>
                              <Link to="/refunds" className="underline hover:text-foreground">
                                3-Day Exchange Policy
                              </Link>
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        {/* ── Wishlist Tab ── */}
        {activeTab === "wishlist" && (
          <div>
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-display text-2xl font-black">Your Wishlist</h2>
              <Link to="/shop" className="inline-flex items-center gap-1 text-xs uppercase tracking-widest text-primary font-semibold hover:underline">
                Browse more
              </Link>
            </div>
            {!wishlist?.length ? (
              <div className="rounded-2xl border border-dashed border-border p-16 text-center bg-card">
                <Heart className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <p className="text-lg font-semibold">Your wishlist is empty</p>
                <p className="text-sm text-muted-foreground mt-1">Save items you love — find them here later.</p>
                <Link to="/shop" className="inline-flex items-center gap-2 mt-6 bg-primary text-primary-foreground px-6 py-3 text-xs uppercase tracking-widest font-bold rounded-lg hover:opacity-90 transition-opacity">
                  Explore Products <ChevronRight className="h-4 w-4" />
                </Link>
              </div>
            ) : (
              <div className="grid gap-6 grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                {wishlist.map((item: any) => (
                  <ProductCard
                    key={item.product_id}
                    product={{
                      id: item.products.id,
                      slug: item.products.slug,
                      title: item.products.title,
                      price_cents: item.products.price_cents,
                      image_urls: item.products.image_urls,
                      category: item.products.category,
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── Saved Designs Tab ── */}
        {activeTab === "designs" && (
          <div>
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-display text-2xl font-black">Saved Designs</h2>
              <Link to="/create" className="inline-flex items-center gap-1 text-xs uppercase tracking-widest text-primary font-semibold hover:underline">
                <Sparkles className="h-3.5 w-3.5" /> New design
              </Link>
            </div>
            {!designs?.length ? (
              <div className="rounded-2xl border border-dashed border-border p-16 text-center bg-card">
                <Sparkles className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <p className="text-lg font-semibold">No saved designs</p>
                <p className="text-sm text-muted-foreground mt-1">Create a custom tee and save your design here.</p>
                <Link to="/create" className="inline-flex items-center gap-2 mt-6 bg-primary text-primary-foreground px-6 py-3 text-xs uppercase tracking-widest font-bold rounded-lg hover:opacity-90 transition-opacity">
                  Create a Design <ChevronRight className="h-4 w-4" />
                </Link>
              </div>
            ) : (
              <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {designs.map((d) => (
                  <div key={d.id} className="bg-card border border-border rounded-xl overflow-hidden hover:border-primary/30 transition-colors group">
                    <div className="relative h-48 bg-muted overflow-hidden">
                      <DesignImage path={d.design_file_url} />
                      <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors" />
                    </div>
                    <div className="p-4">
                      <h3 className="text-sm font-bold uppercase tracking-wider">Custom Tee</h3>
                      <p className="text-xs text-muted-foreground mt-1">Color: <span className="font-semibold capitalize">{d.base_color}</span></p>
                      <p className="text-xs text-muted-foreground">Created: {new Date(d.created_at).toLocaleDateString()}</p>
                      <button
                        onClick={async () => {
                          try {
                            const { data: signed, error } = await supabase.storage
                              .from("user-graphics")
                              .createSignedUrl(d.design_file_url, 60 * 60 * 24 * 7);
                            if (error) throw error;
                            addItem({
                              custom_design_id: d.id,
                              title: `Custom Tee · ${d.base_color}`,
                              image: signed.signedUrl,
                              size: "L",
                              unit_price_cents: 209900,
                            });
                            toast.success("Added custom tee to bag");
                          } catch {
                            toast.error("Failed to re-add design to bag");
                          }
                        }}
                        className="mt-3 w-full bg-primary text-primary-foreground py-2 text-xs uppercase tracking-widest font-bold rounded-lg hover:opacity-90 transition-opacity"
                      >
                        Re-add to Bag
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {exchangeOrder && (
        <ExchangeRequestModal
          order={exchangeOrder}
          onClose={() => setExchangeOrder(null)}
          onSubmitted={() => {
            setExchangeOrder(null);
            qc.invalidateQueries({ queryKey: ["my-exchanges", user?.id] });
          }}
        />
      )}
    </div>
  );
}

const EXCHANGE_SIZES = ["S", "M", "L", "XL", "XXL"] as const;

function ExchangeRequestModal({
  order,
  onClose,
  onSubmitted,
}: {
  order: any;
  onClose: () => void;
  onSubmitted: () => void;
}) {
  const items = (order.order_items ?? []) as any[];
  const [itemId, setItemId] = useState<string>(items[0]?.id ?? "");
  const [reason, setReason] = useState<ExchangeReason>(EXCHANGE_REASONS[0]);
  const [requestedSize, setRequestedSize] = useState<string>(items[0]?.size || "L");
  const [requestedColor, setRequestedColor] = useState<string>(items[0]?.color || "");
  const [notes, setNotes] = useState("");

  const requestExchangeFn = useServerFn(requestOrderExchange);
  const m = useMutation({
    mutationFn: () =>
      requestExchangeFn({
        data: {
          order_id: order.id,
          item_id: itemId || undefined,
          reason,
          requested_size: requestedSize,
          requested_color: requestedColor.trim() || undefined,
          notes,
        },
      }),
    onSuccess: () => {
      toast.success("3-day exchange request submitted!");
      onSubmitted();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to submit exchange request");
    },
  });

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-card border border-border w-full max-w-md rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-widest text-accent">3-Day Exchange Policy</p>
            <h3 className="text-lg font-black">Order #{order.id.slice(0, 8).toUpperCase()}</h3>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 hover:bg-secondary rounded">
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate();
          }}
          className="p-5 space-y-4 text-sm"
        >
          {items.length > 1 && (
            <div>
              <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground block mb-1">
                Item to Exchange
              </label>
              <select
                value={itemId}
                onChange={(e) => setItemId(e.target.value)}
                className="w-full border border-border bg-background px-3 py-2 text-xs"
              >
                {items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.title_snapshot} (Size {it.size})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground block mb-1">
              Reason for Exchange
            </label>
            <select
              value={reason}
              onChange={(e) => setReason(e.target.value as ExchangeReason)}
              className="w-full border border-border bg-background px-3 py-2 text-xs"
            >
              {EXCHANGE_REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground block mb-1">
                Replacement Size
              </label>
              <select
                value={requestedSize}
                onChange={(e) => setRequestedSize(e.target.value)}
                className="w-full border border-border bg-background px-3 py-2 text-xs"
              >
                {EXCHANGE_SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground block mb-1">
                Color (Optional)
              </label>
              <input
                value={requestedColor}
                onChange={(e) => setRequestedColor(e.target.value)}
                placeholder="e.g. Black"
                className="w-full border border-border bg-background px-3 py-2 text-xs"
              />
            </div>
          </div>

          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground block mb-1">
              Notes (Optional)
            </label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Share details (unopened/unused with tags intact)..."
              className="w-full border border-border bg-background px-3 py-2 text-xs"
            />
          </div>

          <p className="text-[11px] text-muted-foreground leading-relaxed bg-secondary/40 p-2.5 border border-border">
            Exchanges are available within <strong>3 days of delivery</strong> only. Items must be unused, unwashed, and have original tags intact.
          </p>

          <button
            type="submit"
            disabled={m.isPending}
            className="w-full bg-foreground text-background py-3 text-xs font-bold uppercase tracking-widest hover:opacity-90 disabled:opacity-50"
          >
            {m.isPending ? "Submitting..." : "Submit 3-Day Exchange Request"}
          </button>
        </form>
      </div>
    </div>
  );
}
