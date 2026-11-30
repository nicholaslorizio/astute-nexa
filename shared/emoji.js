/* Emoji for Relay's picker, and :shortcodes: that Claude (or anyone writing Markdown) can use. Shared by the browser and the server. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NexaEmoji = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // [emoji, shortcode, more words to search by]
  const LIST = [
    ['😀', 'grinning', 'smile happy'], ['😃', 'smiley', 'happy'], ['😄', 'smile', 'happy laugh'], ['😁', 'grin', 'happy'], ['😆', 'laughing', 'lol'],
    ['😅', 'sweat_smile', 'phew'], ['😂', 'joy', 'laugh tears lol'], ['🙂', 'slightly_smiling_face', 'smile'], ['😉', 'wink', ''], ['😊', 'blush', 'happy'],
    ['😍', 'heart_eyes', 'love'], ['🥰', 'smiling_face_with_hearts', 'love'], ['😘', 'kissing_heart', 'kiss'], ['😎', 'sunglasses', 'cool'], ['🤩', 'star_struck', 'wow'],
    ['🤔', 'thinking', 'hmm'], ['🤨', 'raised_eyebrow', 'skeptical'], ['😐', 'neutral_face', 'meh'], ['🙄', 'roll_eyes', 'eyeroll'], ['😬', 'grimacing', 'awkward'],
    ['😴', 'sleeping', 'tired'], ['😷', 'mask', 'sick'], ['🤯', 'exploding_head', 'mind blown'], ['🥳', 'partying_face', 'party celebrate'], ['😢', 'cry', 'sad'],
    ['😭', 'sob', 'sad cry'], ['😤', 'triumph', 'frustrated'], ['😡', 'rage', 'angry mad'], ['😱', 'scream', 'shock'], ['🙏', 'pray', 'thanks please'],
    ['👍', '+1', 'thumbsup yes ok like'], ['👎', '-1', 'thumbsdown no'], ['👌', 'ok_hand', 'ok'], ['✌️', 'v', 'peace'], ['🤝', 'handshake', 'deal'],
    ['👏', 'clap', 'applause'], ['🙌', 'raised_hands', 'hooray'], ['👋', 'wave', 'hello hi bye'], ['💪', 'muscle', 'strong'], ['👀', 'eyes', 'look'],
    ['❤️', 'heart', 'love'], ['💙', 'blue_heart', 'love'], ['💯', '100', 'perfect'], ['🔥', 'fire', 'hot lit'], ['✨', 'sparkles', 'new shiny'],
    ['⭐', 'star', 'favorite'], ['🎉', 'tada', 'party celebrate congrats'], ['🎊', 'confetti_ball', 'party'], ['🎁', 'gift', 'present'], ['🏆', 'trophy', 'win'],
    ['✅', 'white_check_mark', 'done yes check'], ['☑️', 'ballot_box_with_check', 'done'], ['❌', 'x', 'no wrong'], ['⚠️', 'warning', 'careful'], ['❗', 'exclamation', 'important'],
    ['❓', 'question', 'ask'], ['💡', 'bulb', 'idea'], ['📌', 'pushpin', 'pin'], ['📎', 'paperclip', 'attach'], ['📅', 'date', 'calendar'],
    ['📆', 'calendar', 'schedule'], ['⏰', 'alarm_clock', 'time reminder'], ['⏳', 'hourglass_flowing_sand', 'waiting'], ['📞', 'telephone_receiver', 'call phone'], ['📹', 'video_camera', 'video call'],
    ['💻', 'computer', 'laptop'], ['📧', 'email', 'mail'], ['📝', 'memo', 'note write'], ['📊', 'bar_chart', 'chart stats'], ['📈', 'chart_with_upwards_trend', 'growth up'],
    ['📉', 'chart_with_downwards_trend', 'down'], ['💰', 'moneybag', 'money'], ['💵', 'dollar', 'money'], ['🚀', 'rocket', 'launch ship'], ['🎯', 'dart', 'target goal'],
    ['🔒', 'lock', 'secure private'], ['🔑', 'key', 'password'], ['🛡️', 'shield', 'security protect'], ['🐛', 'bug', 'issue'], ['⚙️', 'gear', 'settings'],
    ['☕', 'coffee', 'break'], ['🍕', 'pizza', 'food lunch'], ['🌟', 'star2', 'great'], ['☀️', 'sunny', 'sun weather'], ['🌧️', 'cloud_with_rain', 'rain'],
    ['❄️', 'snowflake', 'snow winter'], ['🎄', 'christmas_tree', 'holiday'], ['🌍', 'earth_americas', 'world'], ['🏠', 'house', 'home'], ['✈️', 'airplane', 'travel flight'],
  ];
  const BY_CODE = {};
  for (const [e, code] of LIST) BY_CODE[code] = e;
  // other names people (and Claude) often write
  Object.assign(BY_CODE, { thumbsup: '👍', thumbsdown: '👎', check: '✅', heavy_check_mark: '✔️', smiley_face: '🙂', laugh: '😂', party: '🥳',
    raised_hand: '✋', point_right: '👉', point_left: '👈', point_up: '☝️', point_down: '👇', calendar_spiral: '🗓️', lightbulb: '💡', phone: '📞', shipit: '🚀' });

  /** Turns :shortcodes: into emoji. Unknown ones stay as they are. */
  function shortcodes(text) {
    return String(text ?? '').replace(/:([a-z0-9_+-]{1,40}):/g, (m, code) => BY_CODE[code] || m);
  }
  return { LIST, BY_CODE, shortcodes };
});
