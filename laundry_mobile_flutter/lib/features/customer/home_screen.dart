import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../../core/assets/app_mascot_assets.dart';
import '../../core/config/app_config.dart';
import '../../core/network/api_exception.dart';
import '../../core/theme/app_colors.dart';
import '../../core/utils/wib_time.dart';
import '../../shared/widgets/app_buttons.dart';
import '../../shared/widgets/app_toast.dart';
import '../../shared/qr_saver.dart';
import '../../shared/widgets/bank_brand.dart';
import '../../shared/widgets/mascot_message_card.dart';
import '../../shared/widgets/pin_pad.dart';
import '../../shared/widgets/status_badge.dart';
import '../../shared/widgets/user_avatar.dart';
import '../auth/auth_controller.dart';
import '../auth/change_password_screen.dart';
import '../auth/edit_profile_screen.dart';
import 'customer_controller.dart';
import 'models/customer_models.dart';
import 'wallet_controller.dart';

part 'home/home_models.dart';
part 'home/home_widgets.dart';
part 'home/home_page.dart';
part 'home/promo_page.dart';
part 'home/location_page.dart';
part 'home/order_page.dart';
part 'home/account_page.dart';
part 'home/location_detail_page.dart';
part 'home/booking_machines_page.dart';
part 'home/order_checkout_page.dart';
part 'home/wallet_pin_sheet.dart';
part 'home/wallet_pin_settings_page.dart';
part 'home/payment_qris_page.dart';
part 'home/payment_va_page.dart';
part 'home/payment_attempt_flow.dart';
part 'home/order_detail_page.dart';
part 'home/order_success_page.dart';
part 'home/scan_qr_page.dart';
part 'home/notification_page.dart';
part 'home/topup_page.dart';
part 'home/member_dashboard_page.dart';
part 'home/rewards_page.dart';
part 'home/delete_account_page.dart';

const _blue = AppColors.primaryDark;
const _primary = AppColors.primary;
const _bg = AppColors.background;
const _textDark = AppColors.textDark;
const _textMuted = AppColors.textMuted;
const _line = AppColors.border;

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  _MainTab _tab = _MainTab.home;
  bool _popupScheduled = false;

  /// Batch 6 (S7): tipe mesin yang dipilih dari tombol Washing/Dryer di
  /// beranda → tab awal di detail outlet. null = bawaan (mesin cuci).
  _MachineType? _preferredType;

  /// Data dashboard dimuat oleh CustomerController (ProxyProvider) saat auth
  /// siap. Di sini hanya menampilkan pop-up promosi begitu datanya tiba.
  void _maybeShowPopup(CustomerController controller) {
    if (_popupScheduled) return;
    final popups = controller.popupBanners;
    if (popups.isEmpty) return;
    _popupScheduled = true;
    controller.markPopupShown();
    final banner = popups.first;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      showDialog<void>(
        context: context,
        barrierDismissible: true,
        builder: (_) => _BannerPopupDialog(banner: banner),
      );
    });
  }

  @override
  Widget build(BuildContext context) {
    // Pantau pop-up banner; tampilkan sekali saat data siap.
    _maybeShowPopup(context.watch<CustomerController>());
    return Scaffold(
      backgroundColor: _bg,
      body: SafeArea(
        bottom: false,
        child: IndexedStack(
          index: _tab.index,
          children: [
            _HomePage(
              onOpenAccount: _openAccount,
              onOpenScan: _openScan,
              onOpenLocation: () => setState(() {
                _preferredType = null;
                _tab = _MainTab.location;
              }),
              onOpenLocationFor: (type) => setState(() {
                _preferredType = type;
                _tab = _MainTab.location;
              }),
              onOpenPromo: () => setState(() => _tab = _MainTab.promo),
            ),
            const _PromoPage(),
            _LocationPage(onOpenDetail: _openLocationDetail),
            const _OrderPage(),
          ],
        ),
      ),
      bottomNavigationBar: _MainBottomBar(
        tab: _tab,
        onTap: (tab) {
          setState(() => _tab = tab);
          // Tab Order hidup terus di IndexedStack → muat ulang status terbaru
          // (bayar / mesin berjalan / selesai) setiap kali dibuka.
          if (tab == _MainTab.order) _refreshOrders();
        },
        onScan: _openScan,
      ),
    );
  }

  Future<void> _openAccount() async {
    // Halaman Akun bisa mengembalikan tab tujuan (dari bottom bar-nya) →
    // kembali ke Home lalu pindah ke tab tersebut.
    final tab = await Navigator.of(
      context,
    ).push<_MainTab>(MaterialPageRoute(builder: (_) => const _AccountPage()));
    if (!mounted || tab == null) return;
    setState(() => _tab = tab);
  }

  void _openLocationDetail(OutletOption outlet) {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => _LocationDetailPage(
          outlet: outlet,
          initialType: _preferredType ?? _MachineType.washer,
        ),
      ),
    );
  }

  Future<void> _openScan() async {
    await Navigator.of(
      context,
    ).push(MaterialPageRoute(builder: (_) => const _ScanQrPage()));
    // Setelah scan, status booking/order berubah (mesin dinyalakan).
    if (mounted) _refreshOrders();
  }

  void _refreshOrders() {
    final auth = context.read<AuthController>();
    final user = auth.user;
    final token = auth.accessToken;
    if (user == null || token == null) return;
    unawaited(
      context
          .read<CustomerController>()
          .refreshOrdersAndBookings(user: user, accessToken: token),
    );
  }
}

/// Buka [url] di browser/app eksternal. Diam bila kosong/gagal (UI tetap aman).
Future<void> _openBannerLink(BuildContext context, String? url) async {
  if (url == null || url.trim().isEmpty) return;
  final uri = Uri.tryParse(url.trim());
  if (uri == null) return;
  final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
  if (!ok && context.mounted) {
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(const SnackBar(content: Text('Tidak bisa membuka tautan.')));
  }
}

/// Pop-up promosi/iklan (HOME_POPUP) yang muncul sekali per sesi saat masuk app.
/// Mendukung CTA berlink (mis. ajakan ulasan Google).
class _BannerPopupDialog extends StatelessWidget {
  const _BannerPopupDialog({required this.banner});

  final AppBanner banner;

  @override
  Widget build(BuildContext context) {
    final hasLink = (banner.linkUrl ?? '').trim().isNotEmpty;
    final hasPromo = banner.hasPromo;
    return Dialog(
      backgroundColor: Colors.white,
      insetPadding: const EdgeInsets.symmetric(horizontal: 28, vertical: 24),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
      clipBehavior: Clip.antiAlias,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Stack(
            children: [
              AspectRatio(
                aspectRatio: 1,
                child: Image.network(
                  banner.imageUrl,
                  fit: BoxFit.cover,
                  errorBuilder: (_, _, _) => Container(
                    color: AppColors.tintBlueAlt,
                    child: const Center(
                      child: Icon(
                        Icons.image_outlined,
                        size: 48,
                        color: AppColors.textMutedLight,
                      ),
                    ),
                  ),
                ),
              ),
              Positioned(
                top: 8,
                right: 8,
                child: Material(
                  color: Colors.black.withValues(alpha: 0.35),
                  shape: const CircleBorder(),
                  child: InkWell(
                    customBorder: const CircleBorder(),
                    onTap: () => Navigator.of(context).pop(),
                    child: const Padding(
                      padding: EdgeInsets.all(6),
                      child: Icon(Icons.close, color: Colors.white, size: 20),
                    ),
                  ),
                ),
              ),
            ],
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(18, 16, 18, 18),
            child: Column(
              children: [
                Text(
                  banner.title,
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    fontSize: 17,
                    fontWeight: FontWeight.w700,
                    color: _textDark,
                  ),
                ),
                if (hasPromo) ...[
                  const SizedBox(height: 14),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton.icon(
                      style: FilledButton.styleFrom(
                        backgroundColor: _primary,
                        padding: const EdgeInsets.symmetric(vertical: 12),
                      ),
                      onPressed: () {
                        Clipboard.setData(
                          ClipboardData(text: banner.promoCode!),
                        );
                        Navigator.of(context).pop();
                        ScaffoldMessenger.of(context).showSnackBar(
                          SnackBar(
                            content: Text(
                              'Kode ${banner.promoCode} disalin. Pakai di pembayaran!',
                            ),
                          ),
                        );
                      },
                      icon: const Icon(
                        Icons.confirmation_number_outlined,
                        size: 18,
                      ),
                      label: Text('Salin Kode ${banner.promoCode}'),
                    ),
                  ),
                ] else if (hasLink) ...[
                  const SizedBox(height: 14),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton(
                      style: FilledButton.styleFrom(
                        backgroundColor: _primary,
                        padding: const EdgeInsets.symmetric(vertical: 12),
                      ),
                      onPressed: () {
                        Navigator.of(context).pop();
                        _openBannerLink(context, banner.linkUrl);
                      },
                      child: Text(
                        banner.ctaLabel?.trim().isNotEmpty == true
                            ? banner.ctaLabel!
                            : 'Lihat',
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// Batch 6 (R2): lembar Hubungi Kami (beranda & menu Akun). Setiap baris bisa
/// diketuk: WhatsApp, email, atau telepon.
void _showSupportSheet(BuildContext context) {
  showModalBottomSheet(
    context: context,
    backgroundColor: Colors.white,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
    ),
    builder: (_) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(24, 20, 24, 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Hubungi Kami',
              style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: _textDark),
            ),
            const SizedBox(height: 16),
            _ContactRow(
              icon: Icons.chat,
              label: 'WhatsApp',
              value: '+${AppConfig.supportWhatsApp}',
              uri: Uri.parse('https://wa.me/${AppConfig.supportWhatsApp}'),
            ),
            const SizedBox(height: 12),
            _ContactRow(
              icon: Icons.email_outlined,
              label: 'Email',
              value: AppConfig.supportEmail,
              uri: Uri(scheme: 'mailto', path: AppConfig.supportEmail),
            ),
            const SizedBox(height: 12),
            _ContactRow(
              icon: Icons.headset_mic_outlined,
              label: 'Call Center',
              value: AppConfig.supportPhoneDisplay,
              uri: Uri(scheme: 'tel', path: AppConfig.supportPhoneDisplay.replaceAll('-', '')),
            ),
          ],
        ),
      ),
    ),
  );
}
