/**
 * @format
 */

jest.mock('@react-native-async-storage/async-storage', () => ({
  setItem: jest.fn(() => Promise.resolve(null)),
  getItem: jest.fn(() => Promise.resolve(null)),
  removeItem: jest.fn(() => Promise.resolve(null)),
  clear: jest.fn(() => Promise.resolve(null)),
}));

jest.mock('react-native-webview', () => {
  const React = require('react');
  const { View } = require('react-native');

  return {
    WebView: React.forwardRef((_props: unknown, _ref: unknown) => <View />),
  };
});

jest.mock('react-native-sound', () => {
  const MockSound = function (
    this: {
      play: (callback?: (success: boolean) => void) => void;
      release: () => void;
      setVolume: () => void;
    },
    _source: unknown,
    callback?: (error?: unknown) => void,
  ) {
    this.play = playCallback => playCallback?.(true);
    this.release = () => {};
    this.setVolume = () => {};
    callback?.();
  };

  MockSound.setCategory = jest.fn();

  return MockSound;
});

jest.mock('../assets/sounds/paid.wav', () => 1);

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';

test('renders correctly', async () => {
  let tree: ReactTestRenderer.ReactTestRenderer;

  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });

  expect(tree!).toBeTruthy();
});
