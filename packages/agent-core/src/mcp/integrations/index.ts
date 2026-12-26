// SPDX-License-Identifier: AGPL-3.0-only
// Integrations (builder I3): connector platforms, Google / Microsoft accounts, remote channels. See hub.ts.
export { createIntegrations, INTEGRATIONS_IPC, type Integrations, type IntegrationsDeps } from './hub'
export { loadIntegrationsConfig, type IntegrationsConfig, type IntegrationsFileConfig } from './config'
export { createBroker, type BrokerPort, type BrokerDeps } from './broker'
export { IntegrationError } from './util'
export { PlatformManager, platformCatalogId, type PlatformView, type PlatformId } from './platforms/manager'
export { searchRegistry, parseRegistry, type RegistryEntry } from './platforms/registry'
export { WorkspaceManager, type AccountView } from './workspace/manager'
export { ChannelService, type ChannelView, type ChannelControls } from './channels/service'
export { telegramTransport } from './channels/telegram'
export { slackTransport } from './channels/slack'
export { discordTransport } from './channels/discord'
