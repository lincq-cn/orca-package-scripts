import { defineCheck } from 'orca/testing'
import { fileURLToPath } from 'node:url'

const fixture = fileURLToPath(new URL('../test/fixtures/basic', import.meta.url))
const emptyFixture = fileURLToPath(new URL('../test/fixtures/empty', import.meta.url))

export default defineCheck({
  empty: {},
  emptyScripts: {
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w0',
            kind: 'folder',
            name: 'empty',
            path: emptyFixture,
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }
    },
    events: [
      {
        event: 'workspace.changed',
        payload: {
          context: {
            workspaceId: 'w0',
            branch: 'main',
            displayName: 'empty',
            terminals: []
          }
        }
      }
    ]
  },
  loaded: {
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w1',
            kind: 'folder',
            name: 'fixtures',
            path: fixture,
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }
    },
    events: [
      {
        event: 'workspace.changed',
        payload: {
          context: {
            workspaceId: 'w1',
            branch: 'main',
            displayName: 'fixtures',
            terminals: []
          }
        }
      }
    ]
  },
  remote: {
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'w2',
            kind: 'folder',
            name: 'remote',
            path: '/remote',
            branch: 'main',
            hostId: 'ssh:dev'
          }
        ],
        truncated: false
      }
    },
    events: [
      {
        event: 'workspace.changed',
        payload: {
          context: {
            workspaceId: 'w2',
            branch: 'main',
            displayName: 'remote',
            terminals: []
          }
        }
      }
    ]
  }
})
