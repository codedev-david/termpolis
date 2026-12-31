// Finding and running `aws` for the cloud layer: the shared runner's rules (worldCloudRun.test.ts) with the AWS CLI's own words.
import { describe, it, expect, vi } from 'vitest'
import { createAwsRunner, findAws } from '../../src/main/world/cloud/awsRun'
import { CloudError, type CloudRunDeps } from '../../src/main/world/cloud/cloudRun'
import { awsProfiles, awsStacks } from '../../src/main/world/cloud/awsCommands'

const has = (...files: string[]) => async (f: string): Promise<void> => { if (!files.includes(f)) throw new Error('ENOENT') }

describe('findAws', () => {
  it('runs aws by its full path', async () => {
    expect(await findAws({ PATH: '/usr/bin:/usr/local/bin' }, 'darwin', has('/usr/local/bin/aws'))).toEqual({ bin: '/usr/local/bin/aws', args: [] })
    expect(await findAws({ PATH: 'C:\\Windows;C:\\Program Files\\Amazon\\AWSCLIV2' }, 'win32', has('C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe'))).toEqual({ bin: 'C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe', args: [] })
  })
  it('on Windows never takes a .cmd file, which would need a shell', async () => {
    expect(await findAws({ PATH: 'C:\\Python\\Scripts' }, 'win32', has('C:\\Python\\Scripts\\aws.cmd'))).toBeNull()
  })
  it('never takes one from the project folder or a relative one', async () => {
    expect(await findAws({ PATH: '/repo:.:bin' }, 'linux', async () => undefined, '/repo')).toBeNull()
  })
})

const deps = (over: Partial<CloudRunDeps> = {}): CloudRunDeps => ({
  find: async () => ({ bin: '/usr/bin/aws', args: [] }), cwd: () => '/data',
  exec: vi.fn(async () => ({ stdout: '{"ok":1}', stderr: '' })), ...over,
})
const failing = (stderr: string): Partial<CloudRunDeps> => ({ exec: async () => ({ stdout: '', stderr, error: { message: 'Command failed', code: 254 } as never }) })
const kindOf = (p: Promise<unknown>): Promise<string> => p.then(() => 'ok', (e: unknown) => (e instanceof CloudError ? e.kind : `not a CloudError: ${String(e)}`))
const stacks = awsStacks('shop', 'us-east-1')

describe('createAwsRunner', () => {
  it('runs a listed command and gives back its JSON, with no pager and no questions', async () => {
    const d = deps()
    expect(await createAwsRunner(d).run(stacks)).toEqual({ ok: 1 })
    expect(d.exec).toHaveBeenCalledWith('/usr/bin/aws', [...stacks.args], expect.objectContaining({ cwd: '/data', timeout: 60_000, tree: true, addEnv: { AWS_PAGER: '', AWS_CLI_AUTO_PROMPT: 'off' } }), undefined)
  })

  it('gives back the words of a command that prints no JSON', async () => {
    expect(await createAwsRunner(deps({ exec: async () => ({ stdout: 'default\r\nshop\n', stderr: '' }) })).run(awsProfiles())).toBe('default\r\nshop\n')
  })

  it('refuses anything that did not come from the list, and starts nothing', async () => {
    const d = deps()
    await expect(createAwsRunner(d).run({ ...stacks })).rejects.toThrow(/not on the list/i)
    expect(d.exec).not.toHaveBeenCalled()
  })

  it.each([
    ['too-old', 'Unknown options: --no-cli-pager'],
    ['too-old', 'aws: error: argument subcommand: Invalid choice, valid choices are:'],
    ['signed-out', 'Unable to locate credentials. You can configure credentials by running "aws configure".'],
    ['signed-out', 'Error loading SSO Token: Token for my-sso does not exist'],
    ['signed-out', 'Error when retrieving token from sso: Token has expired and refresh failed'],
    ['signed-out', 'The SSO session associated with this profile has expired or is otherwise invalid. To refresh this SSO session run aws sso login with the corresponding profile.'],
    ['signed-out', 'An error occurred (ExpiredToken) when calling the ListStacks operation: The security token included in the request is expired'],
    ['signed-out', 'An error occurred (InvalidClientTokenId) when calling the ListStacks operation: The security token included in the request is invalid.'],
    ['signed-out', 'An error occurred (UnrecognizedClientException) when calling the ListGroups operation: The security token included in the request is invalid.'],
    ['signed-out', 'An error occurred (AuthFailure) when calling the DescribeInstanceStatus operation: AWS was not able to validate the provided access credentials'],
    ['no-access', 'An error occurred (AccessDenied) when calling the ListStacks operation: User: arn:aws:iam::123456789012:user/x is not authorized to perform: cloudformation:ListStacks'],
    ['no-access', 'An error occurred (UnauthorizedOperation) when calling the DescribeInstanceStatus operation: You are not authorized to perform this operation.'],
    ['not-found', 'An error occurred (ValidationError) when calling the ListStackResources operation: Stack with id shop does not exist'],
    ['not-found', 'An error occurred (ClusterNotFoundException) when calling the DescribeServices operation: Cluster not found.'],
    ['not-found', 'The config profile (shop) could not be found'],
    ['busy', 'An error occurred (ThrottlingException) when calling the GetMetricData operation (reached max retries: 2): Rate exceeded'],
    ['busy', 'An error occurred (RequestLimitExceeded) when calling the DescribeInstanceStatus operation'],
    ['failed', 'An error occurred (InternalFailure) when calling the ListStacks operation'],
  ])('says %s for: %s', async (kind, said) => {
    const e = await createAwsRunner(deps(failing(said))).run(stacks).catch((x: Error) => x)
    expect(e).toBeInstanceOf(CloudError)
    // Only the kind: the CLI's own words can hold account names and ids.
    expect(e).toMatchObject({ kind, message: kind })
  })

  it('says it is not installed when it is not found', async () => {
    expect(await kindOf(createAwsRunner(deps({ find: async () => null })).run(stacks))).toBe('not-installed')
  })
})
