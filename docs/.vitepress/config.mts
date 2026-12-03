import { defineConfig } from 'vitepress'

// https://vitepress.dev/reference/site-config
export default defineConfig({
  title: 'OpenTiny WebMCP-SDKs',
  description: 'OpenTiny WebMCP-SDKs',
  base: '/webmcp-sdk/',
  ignoreDeadLinks: [/^http:\/\/localhost:/],
  vite: {
    server: {
      port: 3000
    }
  },
  themeConfig: {
    // https://vitepress.dev/reference/default-theme-config
    logo: 'logo.png',
    nav: [{ text: '指引', link: '/guide/quick-start', activeMatch: '/guide/quick-start' }],

    sidebar: {
      '/': [
        {
          text: '介绍',
          items: [
            { text: '快速开始', link: '/guide/quick-start' },
            { text: 'WebMCP API 文档', link: '/guide/webmcp-article' },
            { text: '适配场景 与 FAQ', link: '/guide/choose-scene' }
          ]
        },
        {
          text: 'WebMCP-SDKs API',
          items: [
            { text: '全局 API', link: '/webmcp-sdk/global-tools' },
            { text: 'registerPageAgentTool 函数', link: '/webmcp-sdk/page-agent-tool' },
            { text: 'enableInspectAssist 函数', link: '/webmcp-sdk/inspect-assist' },
            { text: 'WebMcpServer 类', link: '/webmcp-sdk/webmcp-server' },
            { text: 'WebMcpClient 类', link: '/webmcp-sdk/webmcp-client' },
            { text: 'createRemoter 函数', link: '/webmcp-sdk/create-remoter' }
          ]
        },
        {
          text: 'WebMCP CLI & Skill',
          items: [
            { text: 'CLI 使用指南', link: '/webmcp-cli/webmcp-cli' },
            { text: 'Skill 使用指南', link: '/webmcp-cli/webmcp-cli-skill' }
          ]
        }
      ]
    },

    socialLinks: [{ icon: 'github', link: 'https://github.com/opentiny' }]
  }
})
