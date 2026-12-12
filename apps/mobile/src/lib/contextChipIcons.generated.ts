import type { ImageSourcePropType } from "react-native";

export const CONTEXT_CHIP_ICON_SOURCES = {
  bot: require("../../assets/context-chip-icons/bot.png"),
  "captain-anchor": require("../../assets/context-chip-icons/captain-anchor.png"),
  "captain-balloon": require("../../assets/context-chip-icons/captain-balloon.png"),
  "captain-bell": require("../../assets/context-chip-icons/captain-bell.png"),
  "captain-bloom": require("../../assets/context-chip-icons/captain-bloom.png"),
  "captain-cactus": require("../../assets/context-chip-icons/captain-cactus.png"),
  "captain-camera": require("../../assets/context-chip-icons/captain-camera.png"),
  "captain-campfire": require("../../assets/context-chip-icons/captain-campfire.png"),
  "captain-cat": require("../../assets/context-chip-icons/captain-cat.png"),
  "captain-chess-knight": require("../../assets/context-chip-icons/captain-chess-knight.png"),
  "captain-chorus": require("../../assets/context-chip-icons/captain-chorus.png"),
  "captain-comet": require("../../assets/context-chip-icons/captain-comet.png"),
  "captain-cottage": require("../../assets/context-chip-icons/captain-cottage.png"),
  "captain-die": require("../../assets/context-chip-icons/captain-die.png"),
  "captain-firefly-jar": require("../../assets/context-chip-icons/captain-firefly-jar.png"),
  "captain-gamepad": require("../../assets/context-chip-icons/captain-gamepad.png"),
  "captain-gem": require("../../assets/context-chip-icons/captain-gem.png"),
  "captain-headphones": require("../../assets/context-chip-icons/captain-headphones.png"),
  "captain-heart": require("../../assets/context-chip-icons/captain-heart.png"),
  "captain-horizon": require("../../assets/context-chip-icons/captain-horizon.png"),
  "captain-hourglass": require("../../assets/context-chip-icons/captain-hourglass.png"),
  "captain-key": require("../../assets/context-chip-icons/captain-key.png"),
  "captain-koi": require("../../assets/context-chip-icons/captain-koi.png"),
  "captain-lantern": require("../../assets/context-chip-icons/captain-lantern.png"),
  "captain-letter": require("../../assets/context-chip-icons/captain-letter.png"),
  "captain-lightbulb": require("../../assets/context-chip-icons/captain-lightbulb.png"),
  "captain-lighthouse": require("../../assets/context-chip-icons/captain-lighthouse.png"),
  "captain-lit-window": require("../../assets/context-chip-icons/captain-lit-window.png"),
  "captain-moth": require("../../assets/context-chip-icons/captain-moth.png"),
  "captain-mushroom": require("../../assets/context-chip-icons/captain-mushroom.png"),
  "captain-open-book": require("../../assets/context-chip-icons/captain-open-book.png"),
  "captain-orbit": require("../../assets/context-chip-icons/captain-orbit.png"),
  "captain-owl": require("../../assets/context-chip-icons/captain-owl.png"),
  "captain-palette": require("../../assets/context-chip-icons/captain-palette.png"),
  "captain-paper-boat": require("../../assets/context-chip-icons/captain-paper-boat.png"),
  "captain-potion": require("../../assets/context-chip-icons/captain-potion.png"),
  "captain-quill": require("../../assets/context-chip-icons/captain-quill.png"),
  "captain-radio-tower": require("../../assets/context-chip-icons/captain-radio-tower.png"),
  "captain-ramen": require("../../assets/context-chip-icons/captain-ramen.png"),
  "captain-record": require("../../assets/context-chip-icons/captain-record.png"),
  "captain-rocket": require("../../assets/context-chip-icons/captain-rocket.png"),
  "captain-snow-globe": require("../../assets/context-chip-icons/captain-snow-globe.png"),
  "captain-sprout": require("../../assets/context-chip-icons/captain-sprout.png"),
  "captain-teacup": require("../../assets/context-chip-icons/captain-teacup.png"),
  "captain-telescope": require("../../assets/context-chip-icons/captain-telescope.png"),
  "captain-tent": require("../../assets/context-chip-icons/captain-tent.png"),
  "captain-torii": require("../../assets/context-chip-icons/captain-torii.png"),
  "captain-tv": require("../../assets/context-chip-icons/captain-tv.png"),
  "captain-twin-peaks": require("../../assets/context-chip-icons/captain-twin-peaks.png"),
  "captain-ufo": require("../../assets/context-chip-icons/captain-ufo.png"),
  "captain-umbrella": require("../../assets/context-chip-icons/captain-umbrella.png"),
  "captain-whale": require("../../assets/context-chip-icons/captain-whale.png"),
  "circle-dashed": require("../../assets/context-chip-icons/circle-dashed.png"),
  film: require("../../assets/context-chip-icons/film.png"),
  "git-merge": require("../../assets/context-chip-icons/git-merge.png"),
  "git-pull-request-arrow": require("../../assets/context-chip-icons/git-pull-request-arrow.png"),
  "git-pull-request-closed": require("../../assets/context-chip-icons/git-pull-request-closed.png"),
  "git-pull-request-draft": require("../../assets/context-chip-icons/git-pull-request-draft.png"),
  image: require("../../assets/context-chip-icons/image.png"),
  "message-circle": require("../../assets/context-chip-icons/message-circle.png"),
  "messages-square": require("../../assets/context-chip-icons/messages-square.png"),
  "mouse-pointer-click": require("../../assets/context-chip-icons/mouse-pointer-click.png"),
  server: require("../../assets/context-chip-icons/server.png"),
  skill: require("../../assets/context-chip-icons/skill.png"),
  terminal: require("../../assets/context-chip-icons/terminal.png"),
} as const satisfies Readonly<Record<string, ImageSourcePropType>>;

export const PROVIDER_CHIP_ICONS: Readonly<
  Record<
    string,
    {
      readonly source: ImageSourcePropType;
      readonly tintsIcon: boolean;
      readonly accent?: string;
    }
  >
> = {
  claudeAgent: {
    source: require("../../assets/context-chip-icons/provider-claudeAgent.png"),
    tintsIcon: false,
    accent: "#D97757",
  },
  codex: {
    source: require("../../assets/context-chip-icons/provider-codex.png"),
    tintsIcon: true,
  },
  cursor: {
    source: require("../../assets/context-chip-icons/provider-cursor.png"),
    tintsIcon: true,
  },
  fx: {
    source: require("../../assets/context-chip-icons/provider-fx.png"),
    tintsIcon: true,
  },
  kiro: {
    source: require("../../assets/context-chip-icons/provider-kiro.png"),
    tintsIcon: false,
    accent: "#9046FF",
  },
  muse: {
    source: require("../../assets/context-chip-icons/provider-muse.png"),
    tintsIcon: false,
    accent: "#0081fb",
  },
  opencode: {
    source: require("../../assets/context-chip-icons/provider-opencode.png"),
    tintsIcon: true,
  },
  pi: {
    source: require("../../assets/context-chip-icons/provider-pi.png"),
    tintsIcon: true,
  },
  antigravity: {
    source: require("../../assets/antigravity.png"),
    tintsIcon: false,
    accent: "#5b87bf",
  },
};
