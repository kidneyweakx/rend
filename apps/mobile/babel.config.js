// `react-native-worklets/plugin` must stay last — Reanimated 4 needs it to
// compile worklets, and it has to run after every other transform.

module.exports = function babelConfig(api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    plugins: ['react-native-worklets/plugin'],
  };
};
