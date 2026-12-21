// URLs returned by Apple's /attribution/en endpoint, verified 2026-10-10.
export const appleWeatherAttribution = {
  text: 'Apple Weather',
  url: 'https://developer.apple.com/weatherkit/data-source-attribution/',
  logo: {
    lightUrl:
      'https://weatherkit.apple.com/assets/branding/en/Apple_Weather_blk_en_2X_090122.png',
    darkUrl:
      'https://weatherkit.apple.com/assets/branding/en/Apple_Weather_wht_en_2X_090122.png',
  },
  notice:
    'Ride On route assessments are derived from and modify Apple Weather data.',
} as const;
