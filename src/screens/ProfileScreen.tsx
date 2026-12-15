import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator, Alert, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from "react-native";
// ScrollView is used twice in this file: the outer page wrapper + a
// horizontal one for the recent-bids carousel.
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "@react-navigation/native";

import { Spinner } from "../components/Spinner";
import { supabase } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { useTranslation, SUPPORTED, type Locale } from "../lib/i18n";
import { errorText } from "../lib/errorText";
import { appVersionLabel } from "../lib/appVersion";
import { useBiddingEnabled } from "../lib/settings";
import { theme, formatEur, formatMonthYear, isAuctionEnded, isAuctionLive } from "../lib/theme";
import { intlLocale } from "../lib/intl";
import {
  pickKycImage, pickKycDocument, uploadKycDocs,
  type PickedFile, type IdSubtype,
} from "../lib/kycUpload";
import type { ProfileRow } from "../lib/types";
import { kycReasonText } from "../lib/kycReasons";
import { KeyboardAvoider } from "../components/KeyboardAwareScroll";

const KYC_ID_TYPES: { value: IdSubtype; key: string }[] = [
  { value: "passport",        key: "register.idPassport" },
  { value: "drivers_license", key: "register.idDriversLicense" },
  { value: "national_id",     key: "register.idNationalId" },
];

interface ExtendedProfile extends ProfileRow {
  created_at?: string | null;
  language?: string | null;
}

interface RecentBid {
  id: string;
  amount_eur: number;
  created_at: string;
  auction: {
    id: string;
    current_bid_eur: number | null;
    status: string;
    end_time: string;
    winner_id: string | null;
    vehicle: { id: string; year: number; make: string; model: string } | null;
  } | null;
}

const LANG_LABELS: Record<Locale, { label: string; flag: string }> = {
  en: { label: "English",  flag: "🇬🇧" },
  de: { label: "Deutsch",  flag: "🇩🇪" },
  fr: { label: "Français", flag: "🇫🇷" },
  ar: { label: "العربية",  flag: "🇦🇪" },
};

export function ProfileScreen({ navigation }: { navigation: { navigate: (s: string, p?: object) => void } }) {
  const { user, session, signOut } = useAuth();
  const { t, locale, setLocale } = useTranslation();
  const bidding = useBiddingEnabled();
  const [profile, setProfile] = useState<ExtendedProfile | null>(null);
  const [loading, setLoading] = useState(true);

  // KYC re-submit (inline section, shown from the banner)
  const [kycOpen, setKycOpen] = useState(false);
  const [kycIdType, setKycIdType] = useState<IdSubtype | null>(null);
  const [kycPersonalId, setKycPersonalId] = useState<PickedFile | null>(null);
  const [kycTradeLicense, setKycTradeLicense] = useState<PickedFile | null>(null);
  const [kycSubmitting, setKycSubmitting] = useState(false);
  const [fullName, setFullName] = useState("");
  const companyRef = useRef<TextInput>(null);
  const countryRef = useRef<TextInput>(null);
  const phoneRef = useRef<TextInput>(null);
  const [company, setCompany]   = useState("");
  const [country, setCountry]   = useState("");
  const [phone, setPhone]       = useState("");
  const [saving, setSaving] = useState(false);

  const [bids, setBids] = useState<RecentBid[]>([]);

  // Account deletion modal
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);

  // Change-password modal
  const [pwOpen, setPwOpen] = useState(false);
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNew, setPwNew] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");
  const [pwShowNew, setPwShowNew] = useState(false);
  const [pwShowCurrent, setPwShowCurrent] = useState(false);
  const [pwShowConfirm, setPwShowConfirm] = useState(false);
  const [pwSaving, setPwSaving] = useState(false);

  // Load the profile row (select("*") returns the new kyc_rejection_reason +
  // kyc_is_business columns too). Pulled into a callback so we can re-run it on
  // screen focus — the KYC banner then reflects admin approval without a reload.
  const loadProfile = useCallback(async (fill = true): Promise<ExtendedProfile | null> => {
    if (!user) return null;
    const { data: pRow } = await supabase.from("profiles").select("*").eq("id", user.id).single();
    const p = pRow as ExtendedProfile | null;
    // A reload that fails (offline) keeps what is on screen: it used to blank
    // the form and show "KYC pending", and saving that form wiped the profile.
    if (!p) return null;
    setProfile(p);
    if (fill) {
      setFullName(p.full_name ?? "");
      setCompany(p.company_name ?? "");
      setCountry(p.country ?? "");
      setPhone(p.phone ?? "");
    }
    return p;
  }, [user]);

  useEffect(() => {
    if (!user) { setLoading(false); return; }
    (async () => {
      const [, { data: bRow }] = await Promise.all([
        loadProfile(),
        supabase
          .from("bids")
          .select(`
            id, amount_eur, created_at,
            auction:auctions!auction_id (
              id, current_bid_eur, status, end_time, winner_id,
              vehicle:vehicles!vehicle_id (id, year, make, model)
            )
          `)
          .eq("bidder_id", user.id)
          .order("created_at", { ascending: false })
          .limit(30),
      ]);
      setBids((bRow as unknown as RecentBid[]) ?? []);
      setLoading(false);
    })();
  }, [user, loadProfile]);

  // Refetch the profile whenever the screen regains focus so the KYC banner
  // reflects admin approval/rejection. Skips the very first focus (the effect
  // above already loaded it) is not necessary — a cheap single-row read.
  useFocusEffect(
    useCallback(() => {
      if (user) void loadProfile();
    }, [user, loadProfile]),
  );

  const save = async () => {
    if (!user || saving) return;
    setSaving(true);
    const values = { full_name: fullName, company_name: company || null, country: country || null, phone: phone || null };
    if (!profile) {
      // Opened offline, so the form was never filled from the stored profile:
      // load it now and save only what was typed (an empty field keeps its
      // stored value). Saving the empty form used to wipe the profile.
      const p = await loadProfile(false);
      if (!p) { setSaving(false); Alert.alert(t("profile.saveFailed"), t("authErr.network")); return; }
      values.full_name = values.full_name || p.full_name || "";
      values.company_name = values.company_name ?? p.company_name ?? null;
      values.country = values.country ?? p.country ?? null;
      values.phone = values.phone ?? p.phone ?? null;
      setFullName(values.full_name); setCompany(values.company_name ?? "");
      setCountry(values.country ?? ""); setPhone(values.phone ?? "");
    }
    const { error } = await supabase.from("profiles").update(values).eq("id", user.id);
    setSaving(false);
    if (error) { Alert.alert(t("profile.saveFailed"), errorText(error, t, "profile.saveFailedBody")); return; }
    Alert.alert(t("profile.savedTitle"), t("profile.saved"));
  };

  const confirmSignOut = () => {
    Alert.alert(t("profile.signOutConfirmTitle"), t("profile.signOutConfirmBody"), [
      { text: t("pw.cancel"), style: "cancel" },
      { text: t("nav.signOut"), style: "destructive", onPress: () => { void signOut(); } },
    ]);
  };

  const openChangePw = () => {
    setPwCurrent(""); setPwNew(""); setPwConfirm("");
    setPwShowNew(false); setPwShowConfirm(false); setPwShowCurrent(false);
    setPwOpen(true);
  };

  const pwNewRef = useRef<TextInput>(null);
  const pwConfirmRef = useRef<TextInput>(null);
  const changePassword = async () => {
    if (pwSaving) return;
    if (!user?.email) return;
    if (pwNew.length < 8) { Alert.alert(t("pw.change"), t("pw.tooShort")); return; }
    if (pwNew !== pwConfirm) { Alert.alert(t("pw.change"), t("pw.noMatch")); return; }
    setPwSaving(true);
    try {
      // Re-verify the current password before allowing a change.
      const { error: signInErr } = await supabase.auth.signInWithPassword({
        email: user.email,
        password: pwCurrent,
      });
      if (signInErr) {
        Alert.alert(t("pw.change"), t("pw.currentWrong"));
        return;
      }
      const { error: updateErr } = await supabase.auth.updateUser({ password: pwNew });
      if (updateErr) {
        Alert.alert(t("pw.change"), t("pw.changeFailed"));
        return;
      }
      setPwOpen(false);
      Alert.alert(t("pw.change"), t("pw.changed"));
    } catch {
      Alert.alert(t("pw.change"), t("pw.changeFailed"));
    } finally {
      setPwSaving(false);
    }
  };

  const deleteAccount = async () => {
    if (deleteConfirm !== "DELETE" || deleting) return;
    setDeleting(true);
    try {
      const { data, error } = await supabase.functions.invoke("delete-my-account", { body: {} });
      if (error || (data as { ok?: boolean } | null)?.ok === false) {
        Alert.alert(t("deleteAccount.title"), t("deleteAccount.failed"));
        return;
      }
      Alert.alert(t("deleteAccount.title"), t("deleteAccount.success"));
      await signOut();
    } catch {
      Alert.alert(t("deleteAccount.title"), t("deleteAccount.failed"));
    } finally {
      setDeleting(false);
    }
  };

  const openKycResubmit = () => {
    setKycIdType(null);
    setKycPersonalId(null);
    setKycTradeLicense(null);
    setKycOpen((v) => !v);
  };

  const submitKyc = async () => {
    if (kycSubmitting) return;
    const businessAcct = !!profile?.kyc_is_business;
    if (!kycIdType) { Alert.alert(t("register.kycStepTitle"), t("register.needIdType")); return; }
    if (!kycPersonalId) { Alert.alert(t("register.kycStepTitle"), t("register.needPersonalId")); return; }
    if (businessAcct && !kycTradeLicense) { Alert.alert(t("register.kycStepTitle"), t("register.needTradeLicense")); return; }
    const accessToken = session?.access_token;
    if (!accessToken) return;
    setKycSubmitting(true);
    try {
      const res = await uploadKycDocs({
        accessToken,
        personalId: kycPersonalId,
        idSubtype: kycIdType,
        tradeLicense: businessAcct ? kycTradeLicense : null,
        isBusiness: businessAcct,
      });
      if (!res.ok) {
        // Translated only: the upload endpoint answers in English.
        Alert.alert(t("profile.kycResubmit"), res.network ? t("authErr.network") : t("profile.kycUploadFailedBody"));
        return;
      }
      setKycOpen(false);
      await loadProfile();
      Alert.alert(t("profile.kycResubmit"), t("profile.kycResubmitDone"));
    } finally {
      setKycSubmitting(false);
    }
  };

  if (!user) {
    return (
      <View style={[styles.empty, { flex: 1, justifyContent: "center" }]}>
        <Text style={styles.muted}>{t("profile.signin")}</Text>
      </View>
    );
  }
  if (loading) return <Spinner label={t("profile.loading")} />;

  const displayName = profile?.full_name?.trim() || (user.email?.split("@")[0] ?? t("profile.memberFallback"));
  const userInits = makeInitials(profile?.full_name, user.email);

  // Reduce bids to top bid per auction for "Recent activity"
  const byAuction = new Map<string, RecentBid>();
  for (const r of bids) {
    if (!r.auction) continue;
    const cur = byAuction.get(r.auction.id);
    if (!cur || r.amount_eur > cur.amount_eur) byAuction.set(r.auction.id, r);
  }
  const grouped = Array.from(byAuction.values());
  const recent = grouped.slice(0, 5);
  // Treat any ended auction the user won as a win — don't rely on the
  // DB status flipping to "sold" since the time-based flip lags.
  const won = grouped.filter(
    (r) => r.auction && isAuctionEnded(r.auction) && r.auction.winner_id === user.id,
  );

  const kycTag = profile?.kyc_status === "verified"
    ? { bg: theme.colors.successBg, fg: theme.colors.success, l: t("profile.kycOK"),     icon: "shield-checkmark" as const }
    : profile?.kyc_status === "rejected"
    ? { bg: theme.colors.errorBg,   fg: theme.colors.error,   l: t("profile.kycRej"),    icon: "alert-circle"      as const }
    : { bg: theme.colors.warningBg, fg: theme.colors.warning, l: t("profile.kycPending"), icon: "time-outline"      as const };

  return (
    <KeyboardAvoider style={{ flex: 1 }}>
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.colors.bg }}
        contentContainerStyle={{ paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
      <View style={styles.logoBar}>
        <Image source={require("../../assets/logo.jpg")} style={styles.logo} resizeMode="contain" />
      </View>

      {/* Identity card */}
      <LinearGradient
        colors={["#101828", theme.colors.brand]}
        start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
        style={styles.identityCard}
      >
        <View style={styles.avatarRow}>
          <View style={styles.avatarCircle}>
            <Text style={styles.avatarText}>{userInits}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.name}>{displayName}</Text>
            <Text style={styles.email}>{user.email}</Text>
            {profile?.company_name && (
              <View style={styles.companyRow}>
                <Ionicons name="business-outline" size={11} color="rgba(255,255,255,0.85)" />
                <Text style={styles.company}>{profile.company_name}</Text>
              </View>
            )}
          </View>
        </View>

        <View style={styles.tagRow}>
          <View style={[styles.tag, { backgroundColor: "rgba(255,255,255,0.18)" }]}>
            <Ionicons name="person-outline" size={12} color={theme.colors.white} />
            <Text style={[styles.tagText, { color: theme.colors.white }]}>{(() => { const r = profile?.role ?? "buyer"; const k = `profile.role_${r}`; const s = t(k); return s === k ? r.charAt(0).toUpperCase() + r.slice(1) : s; })()}</Text>
          </View>
          {profile && (
            <View style={[styles.tag, { backgroundColor: kycTag.bg }]}>
              <Ionicons name={kycTag.icon} size={12} color={kycTag.fg} />
              <Text style={[styles.tagText, { color: kycTag.fg }]}>{kycTag.l}</Text>
            </View>
          )}
          {profile?.created_at && (
            <View style={[styles.tag, { backgroundColor: "rgba(255,255,255,0.18)" }]}>
              <Ionicons name="calendar-outline" size={12} color={theme.colors.white} />
              <Text style={[styles.tagText, { color: theme.colors.white }]}>
                {t("profile.memberSince", { date: formatMonthYear(profile.created_at, intlLocale(locale)) })}
              </Text>
            </View>
          )}
        </View>
      </LinearGradient>

      {/* KYC status banner — shown while pending or rejected. */}
      {(profile?.kyc_status === "pending" || profile?.kyc_status === "rejected") && (() => {
        const rejected = profile.kyc_status === "rejected";
        return (
          <View style={[styles.kycBanner, rejected ? styles.kycBannerError : styles.kycBannerInfo]}>
            <View style={styles.kycBannerHead}>
              <Ionicons
                name={rejected ? "alert-circle" : "time-outline"}
                size={18}
                color={rejected ? theme.colors.error : theme.colors.brand}
              />
              <Text style={[styles.kycBannerTitle, { color: rejected ? theme.colors.error : theme.colors.brand }]}>
                {rejected ? t("profile.kycBannerRejectedTitle") : t("profile.kycBannerPendingTitle")}
              </Text>
            </View>
            <Text style={styles.kycBannerBody}>
              {rejected ? t("profile.kycBannerRejectedBody") : t("profile.kycBannerPendingBody")}
            </Text>
            {rejected && profile.kyc_rejection_reason ? (
              <Text style={styles.kycReason}>
                <Text style={styles.kycReasonLabel}>{t("profile.kycReasonLabel")}: </Text>
                {kycReasonText(profile.kyc_rejection_reason, locale)}
              </Text>
            ) : null}

            {rejected && (
              <Pressable
                onPress={openKycResubmit}
                style={({ pressed }) => [styles.kycResubmitBtn, pressed && { opacity: 0.9 }]}
              >
                <Ionicons name="cloud-upload-outline" size={16} color={theme.colors.white} />
                <Text style={styles.kycResubmitText}>{t("profile.kycResubmit")}</Text>
              </Pressable>
            )}

            {/* Inline re-submit section */}
            {kycOpen && (
              <View style={styles.kycForm}>
                <Text style={styles.kycFieldLabel}>{t("register.idType")}</Text>
                <View style={styles.kycIdRow}>
                  {KYC_ID_TYPES.map((it) => {
                    const active = kycIdType === it.value;
                    return (
                      <Pressable
                        key={it.value}
                        onPress={() => setKycIdType(it.value)}
                        style={[styles.kycIdChip, active && styles.kycIdChipActive]}
                      >
                        <Text style={[styles.kycIdText, active && styles.kycIdTextActive]} numberOfLines={1}>
                          {t(it.key)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Text style={[styles.kycFieldLabel, { marginTop: 12 }]}>{t("register.personalId")}</Text>
                <KycPicker file={kycPersonalId} onPick={setKycPersonalId} />

                {profile.kyc_is_business && (
                  <>
                    <Text style={[styles.kycFieldLabel, { marginTop: 12 }]}>{t("register.tradeLicense")}</Text>
                    <KycPicker file={kycTradeLicense} onPick={setKycTradeLicense} />
                  </>
                )}

                <Pressable
                  onPress={submitKyc}
                  disabled={kycSubmitting}
                  style={({ pressed }) => [styles.kycSubmitBtn, kycSubmitting && { opacity: 0.6 }, pressed && { opacity: 0.9 }]}
                >
                  {kycSubmitting && <ActivityIndicator size="small" color={theme.colors.white} />}
                  <Text style={styles.kycSubmitText}>
                    {kycSubmitting ? t("register.uploading") : t("profile.kycResubmit")}
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        );
      })()}

      {bidding && (<>
      {/* Recent bid activity — horizontal scroll cards with See All link */}
      <View style={styles.bidsHeaderRow}>
        <View style={styles.bidsHeaderLeft}>
          <Ionicons name="flash-outline" size={16} color={theme.colors.brand} />
          <Text style={styles.bidsHeaderTitle}>{t("profile.myBids")}</Text>
          {grouped.length > 0 && (
            <View style={styles.bidsCountPill}>
              <Text style={styles.bidsCountText}>{grouped.length}</Text>
            </View>
          )}
        </View>
        {grouped.length > 0 && (
          <Pressable
            onPress={() => navigation.navigate("MyBidsList")}
            hitSlop={8}
            style={({ pressed }) => [styles.seeAllBtn, pressed && { opacity: 0.6 }]}
          >
            <Text style={styles.seeAllText}>{t("profile.seeAll")}</Text>
            <Ionicons name="chevron-forward" size={14} color={theme.colors.brand} />
          </Pressable>
        )}
      </View>
      {recent.length === 0 ? (
        <View style={styles.emptyCard}>
          <Ionicons name="flash-outline" size={20} color={theme.colors.textLight} />
          <Text style={styles.emptyCardText}>{t("profile.noBids")}</Text>
        </View>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled"
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.bidsScroll}
          decelerationRate="fast"
          snapToInterval={272}  // bidCard width + gap
          snapToAlignment="start"
        >
          {recent.map((b) => {
            const a = b.auction!;
            const ended = isAuctionEnded(a);
            const live  = isAuctionLive(a);
            const isWinner = ended && a.winner_id === user.id;
            const winning  = !ended && b.amount_eur >= (a.current_bid_eur ?? 0);
            const tag = isWinner
              ? { l: t("bids.won"),    bg: theme.colors.successBg, fg: theme.colors.success, icon: "trophy" as const }
              : ended
              ? { l: t("bids.ended"),  bg: theme.colors.errorBg,   fg: theme.colors.error, icon: "lock-closed" as const }
              : live && winning
              ? { l: t("bids.winning"), bg: theme.colors.successBg, fg: theme.colors.success, icon: "checkmark-circle" as const }
              : { l: t("bids.outbid"),  bg: theme.colors.warningBg, fg: theme.colors.warning, icon: "alert-circle" as const };
            return (
              <Pressable
                key={b.id}
                onPress={() => navigation.navigate(isWinner ? "AuctionWon" : "Auction", { id: a.id })}
                style={({ pressed }) => [styles.bidCard, pressed && { opacity: 0.95, transform: [{ scale: 0.99 }] }]}
              >
                <View style={[styles.bidCardTag, { backgroundColor: tag.bg }]}>
                  <Ionicons name={tag.icon} size={11} color={tag.fg} />
                  <Text style={[styles.bidCardTagText, { color: tag.fg }]}>{tag.l}</Text>
                </View>
                <Text style={styles.bidCardTitle} numberOfLines={2}>
                  {a.vehicle ? `${a.vehicle.year} ${a.vehicle.make} ${a.vehicle.model}` : "—"}
                </Text>
                <View style={styles.bidCardPrices}>
                  <View>
                    <Text style={styles.bidCardLabel}>{t("profile.yourBid")}</Text>
                    <Text style={styles.bidCardYour}>{formatEur(b.amount_eur)}</Text>
                  </View>
                  <View>
                    <Text style={styles.bidCardLabel}>{t("profile.current")}</Text>
                    <Text style={styles.bidCardCurrent}>{formatEur(a.current_bid_eur ?? 0)}</Text>
                  </View>
                </View>
                <View style={styles.bidCardFoot}>
                  <Text style={styles.bidCardFootText}>
                    {isWinner ? t("vehicle.viewInvoice") : t("profile.viewAuction")}
                  </Text>
                  <Ionicons name="arrow-forward" size={12} color={isWinner ? theme.colors.success : theme.colors.brand} />
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      </>)}
      {/* Won auctions — tapping any row jumps straight to the invoice */}
      {won.length > 0 && (
        <>
          <SectionHeader icon="trophy-outline" label={t("profile.wonAuctions")} right={`${won.length}`} />
          <View style={styles.card}>
            {won.map((b, i) => (
              <Pressable
                key={b.id}
                onPress={() => b.auction && navigation.navigate("AuctionWon", { id: b.auction.id })}
                style={({ pressed }) => [styles.bidRow, i === won.length - 1 && { borderBottomWidth: 0 }, pressed && { opacity: 0.95 }]}
              >
                <View style={[styles.wonIconWrap]}>
                  <Ionicons name="trophy" size={16} color={theme.colors.success} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.bidTitle}>
                    {b.auction?.vehicle ? `${b.auction.vehicle.year} ${b.auction.vehicle.make} ${b.auction.vehicle.model}` : "—"}
                  </Text>
                  <Text style={styles.bidSub}>{t("profile.wonAt", { price: formatEur(b.amount_eur) })}</Text>
                </View>
                <Ionicons name="receipt-outline" size={16} color={theme.colors.success} />
              </Pressable>
            ))}
          </View>
        </>
      )}

      {/* Account details form */}
      <SectionHeader icon="person-outline" label={t("profile.section")} />
      <View style={styles.card}>
        <Field label={t("auth.fullName")}><TextInput value={fullName} onChangeText={setFullName} style={styles.input} placeholder={t("profile.phName")} placeholderTextColor={theme.colors.textLight} autoCapitalize="words" autoComplete="name" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => companyRef.current?.focus()} /></Field>
        <Field label={t("auth.company")}><TextInput ref={companyRef} value={company} onChangeText={setCompany} style={styles.input} placeholder="Company GmbH" placeholderTextColor={theme.colors.textLight} autoCapitalize="words" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => countryRef.current?.focus()} /></Field>
        <Field label={t("auth.country")}><TextInput ref={countryRef} value={country} onChangeText={setCountry} style={styles.input} placeholder={t("country.DE")} placeholderTextColor={theme.colors.textLight} autoCapitalize="words" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => phoneRef.current?.focus()} /></Field>
        <Field label={t("profile.phone")}><TextInput ref={phoneRef} value={phone} onChangeText={setPhone} style={styles.input} keyboardType="phone-pad" autoComplete="tel" placeholder="+49 …" placeholderTextColor={theme.colors.textLight} returnKeyType="done" onSubmitEditing={() => { void save(); }} /></Field>
        <Pressable onPress={save} disabled={saving} style={({ pressed }) => [styles.saveBtnShadow, pressed && { opacity: 0.92 }]}>
          <LinearGradient
            colors={[theme.colors.brand, theme.colors.brandDark]}
            start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
            style={styles.saveBtn}
          >
            <Ionicons name="save-outline" size={16} color={theme.colors.white} />
            <Text style={styles.saveBtnText}>{saving ? t("profile.saving") : t("profile.save")}</Text>
          </LinearGradient>
        </Pressable>
      </View>

      {/* Language selector */}
      <SectionHeader icon="language-outline" label={t("profile.language")} />
      <View style={styles.langCard}>
        {SUPPORTED.map((code) => {
          const info = LANG_LABELS[code];
          const active = locale === code;
          return (
            <Pressable
              key={code}
              onPress={() => void setLocale(code)}
              style={({ pressed }) => [styles.langBtn, active && styles.langBtnActive, pressed && { opacity: 0.92 }]}
            >
              <Text style={styles.langFlag}>{info.flag}</Text>
              <Text style={[styles.langLabel, active && { color: theme.colors.brand }]}>{info.label}</Text>
              {active && <Ionicons name="checkmark-circle" size={14} color={theme.colors.brand} />}
            </Pressable>
          );
        })}
      </View>

      {/* Change password */}
      <Pressable
        onPress={openChangePw}
        style={({ pressed }) => [styles.changePwBtn, pressed && { opacity: 0.92 }]}
      >
        <Ionicons name="key-outline" size={18} color={theme.colors.brand} />
        <Text style={styles.changePwText}>{t("pw.change")}</Text>
      </Pressable>

      {/* Sign out — destructive red */}
      <Pressable
        onPress={confirmSignOut}
        style={({ pressed }) => [styles.signOutBtn, pressed && { opacity: 0.92 }]}
      >
        <Ionicons name="log-out-outline" size={18} color={theme.colors.error} />
        <Text style={styles.signOutText}>{t("nav.signOut")}</Text>
      </Pressable>

      {/* Delete account — destructive */}
      <Pressable
        onPress={() => { setDeleteConfirm(""); setDeleteOpen(true); }}
        style={({ pressed }) => [styles.deleteBtn, pressed && { opacity: 0.7 }]}
      >
        <Ionicons name="trash-outline" size={16} color={theme.colors.error} />
        <Text style={styles.deleteBtnText}>{t("deleteAccount.button")}</Text>
      </Pressable>

      <Text style={styles.versionText}>XportACar · {appVersionLabel()}</Text>
      </ScrollView>

      {/* Delete account confirmation modal */}
      <Modal
        visible={deleteOpen}
        transparent
        animationType="fade"
        onRequestClose={() => { if (!deleting) setDeleteOpen(false); }}
      >
        <KeyboardAvoider
          sheet
          style={styles.delBackdrop}
        >
          {/* Scrolls when the keyboard leaves less room than the sheet needs
              (5.5" phones, B-12): it used to slide off the top of the screen,
              with the delete button under the keyboard. */}
          <ScrollView contentContainerStyle={styles.sheetScroll} keyboardShouldPersistTaps="handled" bounces={false} showsVerticalScrollIndicator={false}>
          <View style={styles.delSheet}>
            <View style={styles.delHeader}>
              <View style={styles.delIconWrap}>
                <Ionicons name="warning-outline" size={22} color={theme.colors.error} />
              </View>
              <Text style={styles.delTitle}>{t("deleteAccount.title")}</Text>
              <Pressable onPress={() => { if (!deleting) setDeleteOpen(false); }} hitSlop={10} disabled={deleting}>
                <Ionicons name="close" size={22} color={theme.colors.textMuted} />
              </Pressable>
            </View>

            <Text style={styles.delWarning}>{t("deleteAccount.warning")}</Text>

            <Text style={styles.delLoseIntro}>{t("deleteAccount.loseIntro")}</Text>
            <View style={styles.delBullet}>
              <Ionicons name="ellipse" size={5} color={theme.colors.textMuted} />
              <Text style={styles.delBulletText}>{t("deleteAccount.loseBids")}</Text>
            </View>
            <View style={styles.delBullet}>
              <Ionicons name="ellipse" size={5} color={theme.colors.textMuted} />
              <Text style={styles.delBulletText}>{t("deleteAccount.loseInvoices")}</Text>
            </View>

            <Text style={styles.delRetained}>{t("deleteAccount.retained")}</Text>
              <Text style={styles.delCannotUndo}>{t("deleteAccount.cannotUndo")}</Text>

            <Text style={styles.delInputLabel}>{t("deleteAccount.typeToConfirm")}</Text>
            <TextInput
              value={deleteConfirm}
              onChangeText={setDeleteConfirm}
              placeholder="DELETE"
              placeholderTextColor={theme.colors.textLight}
              autoCapitalize="characters"
              autoCorrect={false}
              editable={!deleting}
              style={styles.delInput}
            />

            <Pressable
              onPress={deleteAccount}
              disabled={deleteConfirm !== "DELETE" || deleting}
              style={({ pressed }) => [
                styles.delConfirmBtn,
                (deleteConfirm !== "DELETE" || deleting) && { opacity: 0.5 },
                pressed && { opacity: 0.9 },
              ]}
            >
              {deleting && <ActivityIndicator size="small" color={theme.colors.white} />}
              <Text style={styles.delConfirmText}>
                {deleting ? t("deleteAccount.deleting") : t("deleteAccount.confirm")}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => { if (!deleting) setDeleteOpen(false); }}
              disabled={deleting}
              style={({ pressed }) => [styles.delCancelBtn, pressed && { opacity: 0.7 }]}
            >
              <Text style={styles.delCancelText}>{t("deleteAccount.cancel")}</Text>
            </Pressable>
          </View>
          </ScrollView>
        </KeyboardAvoider>
      </Modal>

      {/* Change-password modal */}
      <Modal
        visible={pwOpen}
        transparent
        animationType="fade"
        onRequestClose={() => { if (!pwSaving) setPwOpen(false); }}
      >
        <KeyboardAvoider
          sheet
          style={styles.delBackdrop}
        >
          {/* Scrolls when the keyboard leaves too little room (B-12), as above. */}
          <ScrollView contentContainerStyle={styles.sheetScroll} keyboardShouldPersistTaps="handled" bounces={false} showsVerticalScrollIndicator={false}>
          <View style={styles.delSheet}>
            <View style={styles.delHeader}>
              <View style={styles.pwIconWrap}>
                <Ionicons name="key-outline" size={20} color={theme.colors.brand} />
              </View>
              <Text style={styles.delTitle}>{t("pw.change")}</Text>
              <Pressable onPress={() => { if (!pwSaving) setPwOpen(false); }} hitSlop={10} disabled={pwSaving}>
                <Ionicons name="close" size={22} color={theme.colors.textMuted} />
              </Pressable>
            </View>

            <Text style={styles.delInputLabel}>{t("pw.current")}</Text>
            <View style={styles.pwRow}>
              <TextInput
                value={pwCurrent}
                onChangeText={setPwCurrent}
                secureTextEntry={!pwShowCurrent}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => pwNewRef.current?.focus()}
                autoComplete="current-password"
                editable={!pwSaving}
                style={[styles.delInput, styles.pwInput]}
              />
              <Pressable onPress={() => setPwShowCurrent((v) => !v)} hitSlop={8} style={styles.pwEyeBtn}>
                <Ionicons name={pwShowCurrent ? "eye-off-outline" : "eye-outline"} size={20} color={theme.colors.textLight} />
              </Pressable>
            </View>

            <Text style={styles.delInputLabel}>{t("pw.new")}</Text>
            <View style={styles.pwRow}>
              <TextInput
                ref={pwNewRef}
                value={pwNew}
                onChangeText={setPwNew}
                secureTextEntry={!pwShowNew}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => pwConfirmRef.current?.focus()}
                autoComplete="new-password"
                editable={!pwSaving}
                style={[styles.delInput, styles.pwInput]}
              />
              <Pressable onPress={() => setPwShowNew((v) => !v)} hitSlop={8} style={styles.pwEyeBtn}>
                <Ionicons name={pwShowNew ? "eye-off-outline" : "eye-outline"} size={20} color={theme.colors.textLight} />
              </Pressable>
            </View>

            <Text style={styles.delInputLabel}>{t("pw.confirm")}</Text>
            <View style={styles.pwRow}>
              <TextInput
                ref={pwConfirmRef}
                value={pwConfirm}
                onChangeText={setPwConfirm}
                secureTextEntry={!pwShowConfirm}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="go"
                onSubmitEditing={() => { if (!pwSaving) void changePassword(); }}
                autoComplete="new-password"
                editable={!pwSaving}
                style={[styles.delInput, styles.pwInput]}
              />
              <Pressable onPress={() => setPwShowConfirm((v) => !v)} hitSlop={8} style={styles.pwEyeBtn}>
                <Ionicons name={pwShowConfirm ? "eye-off-outline" : "eye-outline"} size={20} color={theme.colors.textLight} />
              </Pressable>
            </View>

            <Text style={styles.pwHint}>{t("pw.min8")}</Text>

            <Pressable
              onPress={changePassword}
              disabled={pwSaving}
              style={({ pressed }) => [styles.pwSaveBtn, pwSaving && { opacity: 0.6 }, pressed && { opacity: 0.9 }]}
            >
              {pwSaving && <ActivityIndicator size="small" color={theme.colors.white} />}
              <Text style={styles.pwSaveText}>{t("pw.save")}</Text>
            </Pressable>

            <Pressable
              onPress={() => { if (!pwSaving) setPwOpen(false); }}
              disabled={pwSaving}
              style={({ pressed }) => [styles.delCancelBtn, pressed && { opacity: 0.7 }]}
            >
              <Text style={styles.delCancelText}>{t("pw.cancel")}</Text>
            </Pressable>
          </View>
          </ScrollView>
        </KeyboardAvoider>
      </Modal>
    </KeyboardAvoider>
  );
}

function SectionHeader({ icon, label, right }: { icon: keyof typeof Ionicons.glyphMap; label: string; right?: string }) {
  return (
    <View style={styles.sectionHeader}>
      <Ionicons name={icon} size={14} color={theme.colors.textLight} />
      <Text style={styles.sectionLabel}>{label}</Text>
      {right && <Text style={styles.sectionRight}>{right}</Text>}
    </View>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={{ marginBottom: 12 }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {children}
    </View>
  );
}

// Photo-or-file picker used by the KYC re-submit section. Mirrors the picker in
// RegisterScreen / AuctionWonScreen.
function KycPicker({ file, onPick }: { file: PickedFile | null; onPick: (f: PickedFile | null) => void }) {
  const { t } = useTranslation();
  const choosePhoto = async () => { const f = await pickKycImage(t); if (f) onPick(f); };
  const chooseFile  = async () => { const f = await pickKycDocument(); if (f) onPick(f); };
  return (
    <>
      <View style={styles.kycPickRow}>
        <Pressable onPress={choosePhoto} style={({ pressed }) => [styles.kycPickBtn, pressed && { opacity: 0.9 }]}>
          <Ionicons name="image-outline" size={18} color={theme.colors.brand} />
          <Text style={styles.kycPickText}>{t("register.choosePhoto")}</Text>
        </Pressable>
        <Pressable onPress={chooseFile} style={({ pressed }) => [styles.kycPickBtn, pressed && { opacity: 0.9 }]}>
          <Ionicons name="document-outline" size={18} color={theme.colors.brand} />
          <Text style={styles.kycPickText}>{t("register.chooseFile")}</Text>
        </Pressable>
      </View>
      {file && (
        <View style={styles.kycFileRow}>
          <Ionicons name="checkmark-circle" size={16} color={theme.colors.success} />
          <Text style={styles.kycFileName} numberOfLines={1}>{file.name}</Text>
          <Pressable onPress={() => onPick(null)} hitSlop={8}>
            <Ionicons name="close-circle" size={18} color={theme.colors.textLight} />
          </Pressable>
        </View>
      )}
    </>
  );
}

function makeInitials(name?: string | null, email?: string | null): string {
  const source = (name && name.trim()) || (email && email.split("@")[0]) || "?";
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

const styles = StyleSheet.create({
  // Logo bar at top
  logoBar: { alignItems: "center", paddingTop: 18, paddingBottom: 6, backgroundColor: theme.colors.bg },
  logo:    { width: 140, height: 50 },

  // Identity card
  identityCard: {
    margin: 16, padding: 20, borderRadius: 20,
    shadowColor: theme.colors.brand, shadowOpacity: 0.18, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 4,
  },
  avatarRow: { flexDirection: "row", alignItems: "center", gap: 14, marginBottom: 16 },
  avatarCircle: {
    width: 64, height: 64, borderRadius: 32,
    backgroundColor: "rgba(255,255,255,0.18)",
    alignItems: "center", justifyContent: "center",
    borderWidth: 2, borderColor: "rgba(255,255,255,0.25)",
  },
  avatarText: { color: theme.colors.white, fontSize: 22, fontWeight: "800", letterSpacing: 0.5 },
  name:  { color: theme.colors.white, fontSize: 18, fontWeight: "800" },
  email: { color: "rgba(255,255,255,0.85)", fontSize: 12, marginTop: 2 },
  companyRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 6 },
  company: { color: "rgba(255,255,255,0.85)", fontSize: 11, fontWeight: "700" },

  tagRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  tag:    { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: theme.radius.full },
  tagText:{ fontSize: 11, fontWeight: "800" },

  // KYC status banner + inline re-submit
  kycBanner: { marginHorizontal: 16, marginTop: -4, marginBottom: 4, padding: 16, borderRadius: theme.radius.xl, borderWidth: 1 },
  kycBannerInfo:  { backgroundColor: theme.colors.brandLight, borderColor: "#b2ddff" },
  kycBannerError: { backgroundColor: theme.colors.errorBg, borderColor: "#fda29b" },
  kycBannerHead:  { flexDirection: "row", alignItems: "center", gap: 8 },
  kycBannerTitle: { fontSize: 14, fontWeight: "800" },
  kycBannerBody:  { fontSize: 12, color: theme.colors.textMuted, lineHeight: 18, marginTop: 6 },
  kycReason:      { fontSize: 12, color: theme.colors.text, lineHeight: 18, marginTop: 8 },
  kycReasonLabel: { fontWeight: "800", color: theme.colors.error },
  kycResubmitBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    marginTop: 12, height: 44, borderRadius: theme.radius.md, backgroundColor: theme.colors.error,
  },
  kycResubmitText: { color: theme.colors.white, fontWeight: "800", fontSize: 13 },
  kycForm: { marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: "rgba(0,0,0,0.06)" },
  kycFieldLabel: { fontSize: 11, fontWeight: "800", color: theme.colors.textMuted, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 },
  kycIdRow: { flexDirection: "row", gap: 8 },
  kycIdChip: {
    flex: 1, height: 40, borderRadius: theme.radius.md, borderWidth: 1, borderColor: theme.colors.borderStrong,
    alignItems: "center", justifyContent: "center", paddingHorizontal: 6, backgroundColor: theme.colors.white,
  },
  kycIdChipActive: { borderColor: theme.colors.brand, backgroundColor: theme.colors.brandLight },
  kycIdText: { fontSize: 12, fontWeight: "700", color: theme.colors.textMuted },
  kycIdTextActive: { color: theme.colors.brand },
  kycPickRow: { flexDirection: "row", gap: 10 },
  kycPickBtn: {
    flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    height: 44, borderRadius: theme.radius.md, borderWidth: 1, borderColor: theme.colors.brand, backgroundColor: theme.colors.white,
  },
  kycPickText: { color: theme.colors.brand, fontWeight: "800", fontSize: 13 },
  kycFileRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8, padding: 10, borderRadius: theme.radius.md, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.white },
  kycFileName: { flex: 1, fontSize: 13, color: theme.colors.text, fontWeight: "600" },
  kycSubmitBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    marginTop: 14, height: 48, borderRadius: theme.radius.lg, backgroundColor: theme.colors.brand,
  },
  kycSubmitText: { color: theme.colors.white, fontWeight: "800", fontSize: 15 },

  // Section headers
  sectionHeader: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 20, paddingTop: 24, paddingBottom: 10 },
  sectionLabel:  { fontSize: 11, fontWeight: "800", color: theme.colors.textLight, textTransform: "uppercase", letterSpacing: 0.6 },
  sectionRight:  { marginLeft: "auto", fontSize: 11, fontWeight: "700", color: theme.colors.textLight },

  // My Bids horizontal section
  bidsHeaderRow: {
    flexDirection: "row", alignItems: "center",
    paddingHorizontal: 20, paddingTop: 28, paddingBottom: 12,
  },
  bidsHeaderLeft: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1 },
  bidsHeaderTitle: { fontSize: 17, fontWeight: "800", color: theme.colors.text, letterSpacing: -0.2 },
  bidsCountPill: {
    paddingHorizontal: 8, paddingVertical: 2, borderRadius: theme.radius.full,
    backgroundColor: theme.colors.brandLight, marginLeft: 2,
  },
  bidsCountText: { fontSize: 11, fontWeight: "800", color: theme.colors.brand },
  seeAllBtn: { flexDirection: "row", alignItems: "center", gap: 2 },
  seeAllText: { fontSize: 13, fontWeight: "800", color: theme.colors.brand },
  bidsScroll: { paddingHorizontal: 16, paddingRight: 16, gap: 12 },
  bidCard: {
    width: 260,
    padding: 16, borderRadius: theme.radius.xl,
    backgroundColor: theme.colors.white,
    shadowColor: "#000", shadowOpacity: 0.06, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, elevation: 3,
    borderWidth: 1, borderColor: theme.colors.border,
  },
  bidCardTag: {
    flexDirection: "row", alignItems: "center", gap: 4,
    alignSelf: "flex-start",
    paddingHorizontal: 8, paddingVertical: 4, borderRadius: theme.radius.full,
    marginBottom: 10,
  },
  bidCardTagText: { fontSize: 10, fontWeight: "800", textTransform: "uppercase", letterSpacing: 0.4 },
  bidCardTitle:   { fontSize: 15, fontWeight: "800", color: theme.colors.text, minHeight: 36 },
  bidCardPrices:  { flexDirection: "row", justifyContent: "space-between", marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.colors.border },
  bidCardLabel:   { fontSize: 10, color: theme.colors.textLight, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.4 },
  bidCardYour:    { fontSize: 16, fontWeight: "800", color: theme.colors.brand, marginTop: 3 },
  bidCardCurrent: { fontSize: 16, fontWeight: "800", color: theme.colors.text, marginTop: 3 },
  bidCardFoot:    { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 12 },
  bidCardFootText:{ fontSize: 11, fontWeight: "800", color: theme.colors.brand, textTransform: "uppercase", letterSpacing: 0.4 },

  // Card
  card: {
    marginHorizontal: 16,
    backgroundColor: theme.colors.white,
    borderRadius: theme.radius.xl,
    padding: 16,
    shadowColor: "#000", shadowOpacity: 0.04, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 2,
  },

  // Bid rows inside Recent/Won cards
  bidRow: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: theme.colors.border,
  },
  bidTitle: { fontSize: 14, fontWeight: "800", color: theme.colors.text },
  bidSub:   { fontSize: 11, color: theme.colors.textLight, marginTop: 3, fontWeight: "600" },
  statusTag:{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: theme.radius.full },
  statusTagText: { fontSize: 10, fontWeight: "800", textTransform: "uppercase", letterSpacing: 0.4 },
  wonIconWrap: { width: 36, height: 36, borderRadius: 18, backgroundColor: theme.colors.successBg, alignItems: "center", justifyContent: "center" },

  emptyCard: {
    flexDirection: "row", alignItems: "center", gap: 12,
    marginHorizontal: 16, padding: 16,
    backgroundColor: theme.colors.white,
    borderRadius: theme.radius.xl, borderWidth: 1, borderColor: theme.colors.border, borderStyle: "dashed",
  },
  emptyCardText: { fontSize: 12, color: theme.colors.textLight, fontWeight: "600", flex: 1 },

  // Account form
  fieldLabel: { fontSize: 11, fontWeight: "800", color: theme.colors.textMuted, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 },
  input: { height: 46, borderRadius: theme.radius.md, borderWidth: 1, borderColor: theme.colors.border, paddingHorizontal: 14, color: theme.colors.text, fontSize: 14, backgroundColor: theme.colors.white },
  saveBtnShadow: { marginTop: 8, borderRadius: theme.radius.lg, shadowColor: theme.colors.brand, shadowOpacity: 0.3, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 3 },
  saveBtn: { height: 48, borderRadius: theme.radius.lg, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 8 },
  saveBtnText: { color: theme.colors.white, fontWeight: "800", fontSize: 14 },

  // Language card
  langCard: {
    marginHorizontal: 16,
    backgroundColor: theme.colors.white,
    borderRadius: theme.radius.xl,
    padding: 8,
    shadowColor: "#000", shadowOpacity: 0.04, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 2,
  },
  langBtn: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 12, borderRadius: theme.radius.md },
  langBtnActive: { backgroundColor: theme.colors.brandLight },
  langFlag: { fontSize: 20 },
  langLabel: { flex: 1, fontSize: 14, fontWeight: "700", color: theme.colors.text },

  // Sign out
  signOutBtn: {
    marginHorizontal: 16, marginTop: 12,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    height: 50, borderRadius: theme.radius.lg,
    borderWidth: 1, borderColor: "#fda29b",
    backgroundColor: theme.colors.errorBg,
  },
  signOutText: { color: theme.colors.error, fontSize: 14, fontWeight: "800" },

  // Change password button
  changePwBtn: {
    marginHorizontal: 16, marginTop: 24,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    height: 50, borderRadius: theme.radius.lg,
    borderWidth: 1, borderColor: theme.colors.border,
    backgroundColor: theme.colors.white,
  },
  changePwText: { color: theme.colors.brand, fontSize: 14, fontWeight: "800" },

  // Change password modal extras
  pwIconWrap: { width: 40, height: 40, borderRadius: 20, backgroundColor: theme.colors.brandLight, alignItems: "center", justifyContent: "center" },
  pwRow: { justifyContent: "center" },
  pwInput: { paddingRight: 48 },
  pwEyeBtn: { position: "absolute", right: 8, padding: 8 },
  pwHint: { fontSize: 12, color: theme.colors.textLight, fontWeight: "600", marginTop: 2 },
  pwSaveBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    height: 48, borderRadius: theme.radius.lg, backgroundColor: theme.colors.brand, marginTop: 4,
  },
  pwSaveText: { color: theme.colors.white, fontWeight: "800", fontSize: 15 },

  // Delete account (text-style destructive link)
  deleteBtn: {
    marginHorizontal: 16, marginTop: 12,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    height: 44,
  },
  deleteBtnText: { color: theme.colors.error, fontSize: 13, fontWeight: "800" },

  // Delete account modal
  delBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.5)" },
  // Centred while the sheet fits, scrollable once the keyboard leaves less room.
  sheetScroll: { flexGrow: 1, justifyContent: "center", padding: 20 },
  delSheet: { backgroundColor: theme.colors.white, borderRadius: 20, padding: 20, gap: 12 },
  delHeader: { flexDirection: "row", alignItems: "center", gap: 10 },
  delIconWrap: { width: 40, height: 40, borderRadius: 20, backgroundColor: theme.colors.errorBg, alignItems: "center", justifyContent: "center" },
  delTitle: { flex: 1, fontSize: 17, fontWeight: "800", color: theme.colors.text },
  delWarning: { fontSize: 13, color: theme.colors.textMuted, lineHeight: 19 },
  delLoseIntro: { fontSize: 13, fontWeight: "800", color: theme.colors.text, marginTop: 2 },
  delBullet: { flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 4 },
  delBulletText: { flex: 1, fontSize: 13, color: theme.colors.textMuted },
  delRetained: { fontSize: 12, lineHeight: 17, color: theme.colors.textMuted, marginTop: 10 },
  delCannotUndo: { fontSize: 13, fontWeight: "800", color: theme.colors.error, marginTop: 4 },
  delInputLabel: { fontSize: 11, fontWeight: "800", color: theme.colors.textMuted, textTransform: "uppercase", letterSpacing: 0.5, marginTop: 4 },
  delInput: { height: 46, borderRadius: theme.radius.md, borderWidth: 1, borderColor: theme.colors.border, paddingHorizontal: 14, color: theme.colors.text, fontSize: 14, backgroundColor: theme.colors.white },
  delConfirmBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    height: 48, borderRadius: theme.radius.lg, backgroundColor: theme.colors.error, marginTop: 4,
  },
  delConfirmText: { color: theme.colors.white, fontWeight: "800", fontSize: 15 },
  delCancelBtn: { height: 44, alignItems: "center", justifyContent: "center" },
  delCancelText: { color: theme.colors.textMuted, fontWeight: "800", fontSize: 14 },

  versionText: { textAlign: "center", marginTop: 18, fontSize: 11, color: theme.colors.textLight, fontWeight: "600" },

  empty: { padding: 32, alignItems: "center" },
  muted: { color: theme.colors.textLight, textAlign: "center" },
});
