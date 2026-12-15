// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  // Web Speech / Wake Lock / localStorage しか使わないので SPA で十分
  ssr: false,
  app: {
    head: {
      htmlAttrs: { lang: 'ja' },
      title: 'Italiano Speaker',
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'theme-color', content: '#0f7b4a' },
      ],
    },
  },
})
