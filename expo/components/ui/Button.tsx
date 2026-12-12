import { router } from "expo-router";
import type { IconProps } from "phosphor-react-native";
import React from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  PressableStateCallbackType,
  StyleProp,
  StyleSheet,
  View,
  ViewStyle,
} from "react-native";

import Colors from "../../constants/Colors";
import { Text } from "../Themed";

const BUTTON_COLORS = ["primary", "success", "danger"] as const;

type ButtonColor = (typeof BUTTON_COLORS)[number];

const COLOR_PALETTE: Record<ButtonColor, string> = {
  primary: Colors.light.text,
  success: Colors.light.success,
  danger: Colors.light.danger,
};

export type ButtonProps = {
  children: React.ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  loading?: boolean;
  href?: string;
  disabled?: boolean;
  type?: "filled" | "outline";
  icon?: React.ReactElement<IconProps>;
  prependIcon?: React.ReactElement<IconProps>;
  appendIcon?: React.ReactElement<IconProps>;
  size?: "small" | "normal";
  color?: ButtonColor;
  block?: boolean;
  style?: StyleProp<ViewStyle>;
};

const ICON_SIZE_SMALL = 20;
const ICON_SIZE_NORMAL = 30;
const ICON_COLOR_FILLED: string = "white";
const ICON_LABEL_GAP = 8;

// On the web, a label that wraps fills the whole row, which pushes a side
// icon to the button's edge. Inside the text, the icon follows the first word.
const INLINE_LABEL_ICONS = Platform.OS === "web";

const Button: React.FC<ButtonProps> = ({
  children,
  type = "filled",
  size = "normal",
  disabled = false,
  appendIcon,
  href,
  icon,
  onPress,
  onLongPress,
  prependIcon,
  block,
  color = "primary",
  style,
  loading = false,
}) => {
  const isSmall = size === "small";
  const isFilled = type === "filled";
  const iconSize = isSmall ? ICON_SIZE_SMALL : ICON_SIZE_NORMAL;
  const buttonColor = COLOR_PALETTE[color];

  const iconColor = isFilled ? ICON_COLOR_FILLED : buttonColor;

  // Styled icons
  prependIcon =
    prependIcon &&
    React.cloneElement(prependIcon, { size: iconSize, color: iconColor });
  icon = icon && React.cloneElement(icon, { size: iconSize, color: iconColor });
  appendIcon =
    appendIcon &&
    React.cloneElement(appendIcon, { size: iconSize, color: iconColor });

  const buttonStyles = [
    styles.button,
    style,
    icon && (isSmall ? styles.iconSmall : styles.iconNormal),
    !icon && (isSmall ? styles.small : styles.normal),
    prependIcon &&
      (isSmall
        ? styles.smallPrependIconPadding
        : styles.normalPrependIconPadding),
    !prependIcon &&
      !icon &&
      (isSmall ? styles.smallPadding : styles.normalPadding),
    appendIcon &&
      (isSmall
        ? styles.smallAppendIconPadding
        : styles.normalAppendIconPadding),
    !appendIcon &&
      !icon &&
      (isSmall ? styles.smallPadding : styles.normalPadding),
    isFilled
      ? {
          ...styles.border,
          backgroundColor: buttonColor,
          borderColor: buttonColor,
        }
      : { ...styles.border, borderColor: buttonColor },
    disabled && styles.disabled,
    block && styles.block,
  ];

  // react-native-web adds `hovered`, which React Native's types do not declare.
  const pressableStyle = (
    state: PressableStateCallbackType & { hovered?: boolean }
  ) => [
    buttonStyles,
    state.hovered && styles.hovered,
    state.pressed && styles.pressed,
  ];

  const handlePress = href ? () => router.push(href as any) : onPress;

  return (
    <Pressable
      style={pressableStyle}
      onPress={handlePress}
      onLongPress={onLongPress}
      disabled={disabled || loading}
      aria-label={children as string}
    >
      {loading && (
        <View
          style={{
            width: iconSize,
            height: iconSize,
            justifyContent: "center",
            position: "absolute",
          }}
        >
          <ActivityIndicator
            size="small"
            color={isFilled ? "white" : buttonColor}
          />
        </View>
      )}
      <View
        style={{
          ...styles.button,
          opacity: loading ? 0 : 1,
          maxWidth: "100%",
        }}
      >
        {!INLINE_LABEL_ICONS && prependIcon}
        {icon}
        {!icon && (
          <Text
            style={{
              ...styles.buttonText,
              fontSize: isSmall ? 16 : 24,
              color: iconColor,
              fontFamily: isSmall ? "Outfit-Regular" : "Outfit-Bold",
              // One line as tall as the icon centers the icon on the text.
              lineHeight: INLINE_LABEL_ICONS ? iconSize : undefined,
            }}
          >
            {INLINE_LABEL_ICONS && prependIcon && (
              <Text style={[styles.inlineIcon, styles.inlineIconBefore]}>
                {prependIcon}
              </Text>
            )}
            {children}
            {INLINE_LABEL_ICONS && appendIcon && (
              <Text style={[styles.inlineIcon, styles.inlineIconAfter]}>
                {appendIcon}
              </Text>
            )}
          </Text>
        )}
        {!INLINE_LABEL_ICONS && appendIcon}
      </View>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  block: {
    alignSelf: "auto",
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "flex-start",
    gap: ICON_LABEL_GAP,
    borderCurve: "continuous",
  },
  iconSmall: {
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderRadius: 8,
  },
  iconNormal: {
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderRadius: 16,
  },
  small: {
    borderRadius: 8,
  },
  normal: {
    borderRadius: 16,
  },
  smallPadding: {
    paddingHorizontal: 14,
    paddingVertical: 5,
  },
  normalPadding: {
    paddingHorizontal: 26,
    paddingVertical: 15,
  },
  smallPrependIconPadding: {
    paddingLeft: 8,
    paddingRight: 14,
    paddingVertical: 5,
  },
  normalPrependIconPadding: {
    paddingLeft: 16,
    paddingRight: 26,
    paddingVertical: 15,
  },
  smallAppendIconPadding: {
    paddingLeft: 14,
    paddingRight: 8,
    paddingVertical: 5,
  },
  normalAppendIconPadding: {
    paddingLeft: 26,
    paddingRight: 16,
    paddingVertical: 15,
  },
  // Filled buttons get a border too, so both types share one height.
  border: {
    borderWidth: 2,
  },
  // The icon sits on the text baseline; a zero line height keeps its
  // descender space from making the line taller than the icon.
  inlineIcon: {
    verticalAlign: "top",
    lineHeight: 0,
  },
  inlineIconBefore: {
    marginRight: ICON_LABEL_GAP,
  },
  inlineIconAfter: {
    marginLeft: ICON_LABEL_GAP,
  },
  disabled: {
    opacity: 0.5,
  },
  buttonText: {
    textAlign: "center",
  },
  hovered: {
    opacity: 0.8,
  },
  pressed: {
    opacity: 0.5,
  },
});

export default Button;
