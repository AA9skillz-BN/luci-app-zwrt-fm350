# SPDX-License-Identifier: GPL-3.0-only
# luci-app-zwrt-fm350 —— ZWRT 5G 模组中心（Fibocom FM350-GL Rust 后端 + ZWRT 2.0 LuCI 界面）
#
# 基于 LianXia233/luci-app-fm350（GPL-3.0）Rust 异步守护 fm350d 深度重构，
# 原生内置 MediaTek 0e8d:7127/7126/7125 与 Fibocom 2cb7 双 VID 自动发现、
# 哑口免疫、5702 冷启动上下文重建、CGCONTRDP IPv6 DNS 分离、22 路温度联动、
# 60 秒安全锁频回退、蜂窝流量账单与短信 Webhook 转发。

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-zwrt-fm350
PKG_VERSION:=1.5.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-3.0-only
PKG_MAINTAINER:=AA9skillz-BN
PKG_BUILD_PARALLEL:=1

# ---------------------------------------------------------------- Rust 交叉编译

RUST_DIR:=rust
RUST_BIN:=fm350d
RUST_PROFILE:=release
CARGO?=cargo

ifeq ($(ARCH),aarch64)
  RUST_TARGET:=aarch64-unknown-linux-musl
else ifeq ($(ARCH),x86_64)
  RUST_TARGET:=x86_64-unknown-linux-musl
else ifeq ($(ARCH),i386)
  RUST_TARGET:=i686-unknown-linux-musl
else ifeq ($(ARCH),arm)
  RUST_TARGET:=armv7-unknown-linux-musleabihf
else ifeq ($(ARCH),mipsel)
  RUST_TARGET:=mipsel-unknown-linux-musl
else ifeq ($(ARCH),riscv64)
  RUST_TARGET:=riscv64gc-unknown-linux-musl
else
  RUST_TARGET:=$(ARCH)-unknown-linux-musl
endif

RUST_LINKER_VAR:=CARGO_TARGET_$(shell echo $(RUST_TARGET) | tr 'a-z-' 'A-Z_')_LINKER
RUST_OUT:=$(CURDIR)/$(RUST_DIR)/target/$(RUST_TARGET)/$(RUST_PROFILE)/$(RUST_BIN)

include $(INCLUDE_DIR)/package.mk

LUCI_HTDOCSDIR?=/www/luci-static/resources

define Package/$(PKG_NAME)
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=ZWRT 5G 模组中心（Fibocom FM350-GL）
  URL:=https://github.com/AA9skillz-BN/luci-app-zwrt-fm350
  PROVIDES:=luci-app-fm350
  CONFLICTS:=luci-app-fm350
  DEPENDS:=+luci-base +rpcd-mod-ucode +kmod-usb-net-rndis +kmod-usb-serial-option +curl
endef

define Package/$(PKG_NAME)/description
ZWRT 5G 模组中心（基于 LianXia233/luci-app-fm350 GPL-3.0 重构）：
原生支持 0e8d:7127/7126/7125 与 2cb7 FM350-GL 自动锁口、5702 冷启动恢复、
实时 5G 射频示波器与 CA 载波解码、22 路温度联动 zwrt-fancontrol、
60 秒安全锁频回滚、日/月流量账单、短信 Webhook 推送与脱敏诊断包导出。
endef

define Package/$(PKG_NAME)/conffiles
/etc/config/fm350
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
endef

define Build/Compile
	@echo "==> 编译 Rust 后端（target: $(RUST_TARGET)）"
	cd $(CURDIR)/$(RUST_DIR) && \
		$(RUST_LINKER_VAR)="$(TARGET_CROSS)gcc" \
		$(CARGO) build --$(RUST_PROFILE) --target $(RUST_TARGET) --locked
	@test -f $(RUST_OUT) || (echo "Rust 产物缺失: $(RUST_OUT)" && exit 1)
	@echo "==> 后端二进制: $(RUST_OUT)"
	# Keep RUST_OUT identical to the binary after the package's RSTRIP pass.
	$(RSTRIP) $(RUST_OUT)
endef

define Package/$(PKG_NAME)/install
	# 菜单注册
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) $(CURDIR)/root/usr/share/luci/menu.d/luci-app-zwrt-fm350.json \
		$(1)/usr/share/luci/menu.d/luci-app-zwrt-fm350.json

	# 前端资源（ZWRT 2.0 LuCI JS 视图与轻量化 CSS）
	$(INSTALL_DIR) $(1)$(LUCI_HTDOCSDIR)
	$(CP) $(CURDIR)/htdocs/luci-static/resources/* $(1)$(LUCI_HTDOCSDIR)/

	# 配置、init、keep.d、rpcd ucode 与 ACL
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) $(CURDIR)/root/etc/uci-defaults/99-fm350-network \
		$(1)/etc/uci-defaults/99-fm350-network
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) $(CURDIR)/root/etc/config/fm350 $(1)/etc/config/fm350
	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) $(CURDIR)/root/etc/init.d/$(RUST_BIN) $(1)/etc/init.d/$(RUST_BIN)
	$(INSTALL_BIN) $(CURDIR)/root/etc/init.d/fm350-usb-compat $(1)/etc/init.d/fm350-usb-compat
	$(INSTALL_BIN) $(CURDIR)/root/etc/init.d/zwrt-multiwan $(1)/etc/init.d/zwrt-multiwan
	$(INSTALL_DIR) $(1)/etc/hotplug.d/net
	$(INSTALL_DATA) $(CURDIR)/root/etc/hotplug.d/net/95-zwrt-usbnic $(1)/etc/hotplug.d/net/95-zwrt-usbnic
	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) $(CURDIR)/root/lib/upgrade/keep.d/luci-app-zwrt-fm350 \
		$(1)/lib/upgrade/keep.d/luci-app-zwrt-fm350
	$(INSTALL_DIR) $(1)/usr/share/rpcd/ucode
	$(INSTALL_DATA) $(CURDIR)/root/usr/share/rpcd/ucode/fm350.uc $(1)/usr/share/rpcd/ucode/fm350.uc
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) $(CURDIR)/root/usr/share/rpcd/acl.d/luci-app-zwrt-fm350.json \
		$(1)/usr/share/rpcd/acl.d/luci-app-zwrt-fm350.json

	# Rust 后端二进制与多出口 / USB 共享脚本
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(RUST_OUT) $(1)/usr/sbin/$(RUST_BIN)
	$(INSTALL_BIN) $(CURDIR)/root/usr/sbin/zwrt-usbnic $(1)/usr/sbin/zwrt-usbnic
	$(INSTALL_BIN) $(CURDIR)/root/usr/sbin/zwrt-wan-failover $(1)/usr/sbin/zwrt-wan-failover
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$$$${IPKG_INSTROOT}" ] || {
	/etc/init.d/fm350-usb-compat enable 2>/dev/null || true
	/etc/init.d/fm350d enable 2>/dev/null || true
	/etc/init.d/zwrt-multiwan enable 2>/dev/null || true
	rm -f /tmp/luci-indexcache*
	rm -rf /tmp/luci-modulecache/
	/etc/init.d/rpcd reload 2>/dev/null || true
	exit 0
}
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
[ -n "$$$${IPKG_INSTROOT}" ] || {
	/etc/init.d/fm350d stop 2>/dev/null || true
	/usr/sbin/fm350d hangup >/dev/null 2>&1 || true
	/etc/init.d/fm350d disable 2>/dev/null || true
	/etc/init.d/fm350-usb-compat disable 2>/dev/null || true
	/etc/init.d/zwrt-multiwan stop 2>/dev/null || true
	/etc/init.d/zwrt-multiwan disable 2>/dev/null || true
	[ -x /usr/sbin/zwrt-usbnic ] && /usr/sbin/zwrt-usbnic remove >/dev/null 2>&1 || true
	if [ -f /etc/crontabs/root ] && grep -q '# zwrt-wan-failover' /etc/crontabs/root 2>/dev/null; then
		grep -v '# zwrt-wan-failover' /etc/crontabs/root > /tmp/zwrt-fm350-cron.tmp 2>/dev/null || : > /tmp/zwrt-fm350-cron.tmp
		mv -f /tmp/zwrt-fm350-cron.tmp /etc/crontabs/root
		[ -x /etc/init.d/cron ] && /etc/init.d/cron reload >/dev/null 2>&1 || true
	fi
	rm -f /tmp/luci-indexcache* /tmp/zwrt-fm350-temp /usr/share/nftables.d/ruleset-post/91-zwrt-fm350-ttl.nft
	if command -v nft >/dev/null 2>&1; then
		nft 'add table inet zwrt_fm350_ttl; delete table inet zwrt_fm350_ttl' >/dev/null 2>&1 || true
		nft -a list chain inet fw4 forward 2>/dev/null | sed -n 's/.*!zwrt-fm350: ttl-bypass-offload.*# handle \([0-9][0-9]*\).*/delete rule inet fw4 forward handle \1/p' | nft -f - >/dev/null 2>&1 || true
	fi
	exit 0
}
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
