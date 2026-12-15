import type { ThemeConfig } from 'antd'
import { color, density, font, radius, shadow, space } from './tokens.js'

const formItemGap = space.md + space.xxs

// 两档主题共用同一套颜色与字体，只切换密度：
// - appTheme：登录后的工作模式（顶栏 + 侧栏 + 高密度表格）
// - authTheme：认证流程的品牌模式（居中卡片、48px 控件）
const shared: ThemeConfig = {
  token: {
    colorPrimary: color.brand,
    colorInfo: color.brand,
    colorSuccess: color.success,
    colorWarning: color.warning,
    colorError: color.danger,
    colorText: color.text,
    colorTextSecondary: color.textSecondary,
    colorTextTertiary: color.textMuted,
    colorTextQuaternary: color.textMuted,
    colorTextDisabled: color.textMuted,
    colorTextPlaceholder: color.textMuted,
    colorIcon: color.textSecondary,
    colorIconHover: color.text,
    colorBorder: color.border,
    colorBorderSecondary: color.border,
    colorSplit: color.border,
    colorBgLayout: color.page,
    colorBgContainer: color.surface,
    colorBgContainerDisabled: color.surfaceAlt,
    colorBgElevated: color.surface,
    colorLink: color.brand,
    fontFamily: font.family,
    fontSize: font.size.base,
    borderRadius: radius.md,
    borderRadiusLG: radius.lg,
    borderRadiusSM: radius.sm,
    boxShadow: shadow.card,
    boxShadowSecondary: shadow.float,
    controlHeight: density.app.controlHeight,
    controlHeightLG: density.app.controlHeight + 4,
    controlHeightSM: 30,
  },
  components: {
    Layout: {
      headerBg: color.surface,
      headerHeight: 60,
      headerPadding: '0 24px',
      siderBg: color.surface,
      bodyBg: color.page,
    },
    Menu: {
      itemColor: color.textSecondary,
      itemHoverBg: color.brandTint,
      itemHoverColor: color.brandStrong,
      itemSelectedBg: color.brandSoft,
      itemSelectedColor: color.brandStrong,
      itemBorderRadius: radius.md,
      itemHeight: 42,
      subMenuItemBg: 'transparent',
    },
    Button: {
      fontWeight: font.weight.medium,
      primaryShadow: 'none',
      defaultShadow: 'none',
      dangerShadow: 'none',
      borderColorDisabled: color.border,
    },
    Card: {
      paddingLG: density.app.cardPadding,
      borderRadiusLG: radius.lg,
    },
    Table: {
      headerBg: color.surfaceAlt,
      headerColor: color.textSecondary,
      rowHoverBg: color.brandTint,
      cellPaddingBlock: 14,
      cellPaddingInline: 16,
      borderColor: color.border,
    },
    Input: {
      activeBorderColor: color.brand,
      hoverBorderColor: color.brand,
      activeShadow: `0 0 0 3px ${color.brandSoft}`,
    },
    Tabs: {
      itemColor: color.textSecondary,
      itemHoverColor: color.brandStrong,
      itemSelectedColor: color.brandStrong,
      inkBarColor: color.brand,
    },
    Tag: {
      defaultBg: color.surfaceAlt,
      defaultColor: color.textSecondary,
    },
    Form: {
      labelColor: color.textSecondary,
      labelFontSize: font.size.sm,
      itemMarginBottom: formItemGap,
      verticalLabelPadding: '0 0 6px',
    },
  },
}

export const appTheme: ThemeConfig = shared

export const authTheme: ThemeConfig = {
  ...shared,
  token: {
    ...shared.token,
    fontSize: 15,
    controlHeight: density.auth.controlHeight,
    controlHeightLG: density.auth.controlHeight,
    controlHeightSM: 36,
    borderRadius: radius.lg,
  },
  components: {
    ...shared.components,
    Button: {
      ...shared.components?.Button,
      controlHeight: density.auth.controlHeight,
      controlHeightLG: density.auth.controlHeight,
      fontSize: 16,
      fontWeight: font.weight.semibold,
    },
    Input: {
      ...shared.components?.Input,
      controlHeight: density.auth.controlHeight,
      controlHeightLG: density.auth.controlHeight,
      fontSize: 15,
    },
    Form: {
      ...shared.components?.Form,
      labelFontSize: font.size.base,
    },
  },
}