/**
 * CloudFormation short tags (!Sub, !Ref, !GetAtt, !Join, !If) in YAML pulled in with ${file(...)}.
 *
 * The bug: the main config falls back to the CloudFormation schema when the plain YAML
 * schema fails, but included files were parsed with the plain schema only, so
 * `- ${file(resources/governance.yml)}` threw `YAMLException: unknown tag !<!Sub>`.
 * Serverless loads included files with the CloudFormation schema, so real configs do this.
 *
 * An included file must give the same structure as the same YAML written in the main file.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { test } = require('uvu')
const assert = require('uvu/assert')
const jsYaml = require('js-yaml')
const configorama = require('../../src')
const YAML = require('../../src/parsers/yaml')
const { parseFileContents: parseMainConfig } = require('../../src/utils/parsing/parse')
const { parseFileContents: parseIncludedFile } = require('../../src/resolvers/valueFromFile')

const FIXTURES = path.join(__dirname, 'cfnTags')
const OPTIONS = { options: { stage: 'dev' } }

const fixture = (name) => path.join(FIXTURES, name)
const readFixture = (name) => fs.readFileSync(fixture(name), 'utf8')

/** @type {string[]} */
const tempDirs = []

/**
 * Write a main config that holds an included file's YAML inline, at the place the
 * ${file(...)} reference sits in the fixture config
 * @param {string} head - Config text up to and including the `resources:` line
 * @param {string} body - Indented YAML to put under it
 * @returns {string} Path of the written config
 */
function writeInlineConfig(head, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'configorama-cfn-tags-'))
  tempDirs.push(dir)
  const file = path.join(dir, 'inline.yml')
  fs.writeFileSync(file, `${head}\n${body}\n`)
  return file
}

/**
 * Indent every line of YAML text
 * @param {string} text - YAML text
 * @param {string} first - Prefix for the first line
 * @param {string} rest - Prefix for the other lines
 * @returns {string} Indented text
 */
function indent(text, first, rest) {
  return text.trimEnd().split('\n').map((line, i) => (i === 0 ? first : rest) + line).join('\n')
}

/**
 * Count js-yaml parses while fn runs
 * @param {() => void} fn - Code to run
 * @returns {number} Number of YAML.load calls
 */
function countYamlLoads(fn) {
  const original = jsYaml.load
  let count = 0
  jsYaml.load = function countedLoad(...args) {
    count++
    return original.apply(this, args)
  }
  try {
    fn()
  } finally {
    jsYaml.load = original
  }
  return count
}

const HEAD = [
  'service: cfn-tags',
  'provider:',
  "  stage: ${opt:stage, 'dev'}",
].join('\n')

const EXPECTED_GOVERNANCE = {
  Resources: {
    GovernanceRole: {
      Type: 'AWS::IAM::Role',
      Properties: {
        RoleName: 'cfn-tags-dev-governance',
        AssumeRolePolicyDocument: {
          Version: '2012-10-17',
          Statement: [{
            Effect: 'Allow',
            // CloudFormation pseudo parameter stays for CloudFormation
            Principal: { AWS: { 'Fn::Sub': 'arn:aws:iam::${AWS::AccountId}:root' } },
            Action: 'sts:AssumeRole',
          }],
        },
      },
    },
    AlarmTopic: {
      Type: 'AWS::SNS::Topic',
      // The typed configorama ref resolves, the CloudFormation ref beside it stays
      Properties: { TopicName: { 'Fn::Sub': 'cfn-tags-${AWS::Region}-alarms' } },
    },
    ErrorAlarm: {
      Type: 'AWS::CloudWatch::Alarm',
      Properties: {
        AlarmName: 'cfn-tags-errors',
        AlarmActions: [{ Ref: 'AlarmTopic' }],
        AlarmDescription: { 'Fn::Join': ['-', ['cfn-tags', { Ref: 'AWS::Region' }]] },
        Threshold: { 'Fn::If': ['IsProd', 1, 5] },
      },
    },
  },
  Outputs: {
    GovernanceRoleArn: {
      Value: { 'Fn::GetAtt': ['GovernanceRole', 'Arn'] },
      Export: { Name: { 'Fn::Sub': '${AWS::StackName}-governance-role' } },
    },
  },
}

const EXPECTED_SLACK_DM = {
  SlackDmSubscription: {
    Type: 'AWS::SNS::Subscription',
    Properties: {
      Protocol: 'lambda',
      TopicArn: { Ref: 'AlarmTopic' },
      Endpoint: { 'Fn::GetAtt': ['SlackDmFunction', 'Arn'] },
      FilterPolicy: { 'Fn::Sub': '{"stage":["dev"],"account":["${AWS::AccountId}"]}' },
    },
  },
}

test.after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

// ==========================================
// Whole-file include
// ==========================================

test('whole-file include in a list: !Sub, !Ref, !GetAtt, !Join and !If parse', async () => {
  const config = await configorama(fixture('whole-file-list.yml'), OPTIONS)
  assert.equal(config.resources, [EXPECTED_GOVERNANCE])
})

test('whole-file include as a map value: tags parse', async () => {
  const config = await configorama(fixture('whole-file-map.yml'), OPTIONS)
  assert.equal(config.resources, EXPECTED_GOVERNANCE)
})

test('whole-file include: ${AWS::...} inside !Sub is left for CloudFormation', async () => {
  const config = await configorama(fixture('whole-file-list.yml'), OPTIONS)
  const { Resources, Outputs } = config.resources[0]
  const principal = Resources.GovernanceRole.Properties.AssumeRolePolicyDocument.Statement[0].Principal
  assert.is(principal.AWS['Fn::Sub'], 'arn:aws:iam::${AWS::AccountId}:root')
  assert.is(Resources.AlarmTopic.Properties.TopicName['Fn::Sub'], 'cfn-tags-${AWS::Region}-alarms')
  assert.is(Outputs.GovernanceRoleArn.Export.Name['Fn::Sub'], '${AWS::StackName}-governance-role')
})

// ==========================================
// Sub-key include: ${file(x.yml):key}
// ==========================================

test('sub-key include: selected key holds tags', async () => {
  const config = await configorama(fixture('sub-key.yml'), OPTIONS)
  assert.equal(config.resources[0], { Resources: EXPECTED_GOVERNANCE.Resources })
  assert.equal(config.outputs, EXPECTED_GOVERNANCE.Outputs)
})

test('sub-key include: key picked by a variable, from a file with tags', async () => {
  const config = await configorama(fixture('sub-key.yml'), OPTIONS)
  assert.equal(config.resources[1], { Resources: EXPECTED_SLACK_DM })
})

test('sub-key include: untagged key from a file that has tags elsewhere', async () => {
  const config = await configorama(fixture('sub-key.yml'), OPTIONS)
  assert.is(config.plainKeyFromTaggedFile, 'plain text, no tags in this key')
})

test('sub-key include: selected value is itself a tag', async () => {
  const config = await configorama(fixture('sub-key.yml'), OPTIONS)
  assert.equal(config.taggedLeaf, { Ref: 'AlarmTopic' })
})

// ==========================================
// Inline tag vs. included tag
// ==========================================

test('included file resolves to the same structure as the same YAML inline (list)', async () => {
  const inlineFile = writeInlineConfig(
    `${HEAD}\nresources:`,
    indent(readFixture('resources/governance.yml'), '  - ', '    ')
  )
  const inline = await configorama(inlineFile, OPTIONS)
  const included = await configorama(fixture('whole-file-list.yml'), OPTIONS)
  assert.equal(included.resources, inline.resources)
  assert.equal(inline.resources, [EXPECTED_GOVERNANCE])
})

test('included file resolves to the same structure as the same YAML inline (map)', async () => {
  const inlineFile = writeInlineConfig(
    `${HEAD}\nresources:`,
    indent(readFixture('resources/governance.yml'), '  ', '  ')
  )
  const inline = await configorama(inlineFile, OPTIONS)
  const included = await configorama(fixture('whole-file-map.yml'), OPTIONS)
  assert.equal(included.resources, inline.resources)
})

test('sub-key include resolves to the same structure as the same YAML inline', async () => {
  const inlineFile = writeInlineConfig(
    `${HEAD}\nresources:`,
    indent(readFixture('resources/slack-dm.yml'), '  ', '  ')
  )
  const inline = await configorama(inlineFile, OPTIONS)
  const included = await configorama(fixture('sub-key.yml'), OPTIONS)
  assert.equal(included.resources[1].Resources, inline.resources.enabled.Resources)
  assert.equal(included.taggedLeaf, inline.resources.enabled.Resources.SlackDmSubscription.Properties.TopicArn)
})

test('included file parses to what the main config parser gives for the same text', () => {
  for (const name of ['resources/governance.yml', 'resources/slack-dm.yml', 'resources/plain.yml']) {
    const contents = readFixture(name)
    const asMain = parseMainConfig({ contents, filePath: fixture(name) })
    assert.equal(YAML.parseWithCloudFormationTags(contents), asMain, name)
    assert.equal(parseIncludedFile(contents, fixture(name)), asMain, name)
  }
})

// ==========================================
// Files without tags: unchanged, parsed once
// ==========================================

test('include without tags resolves as before', async () => {
  const config = await configorama(fixture('plain-include.yml'), OPTIONS)
  assert.equal(config.resources, [{
    Resources: {
      PlainBucket: {
        Type: 'AWS::S3::Bucket',
        Properties: {
          BucketName: 'cfn-tags-dev-plain',
          Tags: [{ Key: 'stage', Value: 'dev' }],
        },
      },
    },
  }])
})

test('file without tags gives the plain parse result and is parsed once', () => {
  const contents = readFixture('resources/plain.yml')
  const expected = YAML.parse(contents)
  let parsed
  const loads = countYamlLoads(() => {
    parsed = YAML.parseWithCloudFormationTags(contents)
  })
  assert.equal(parsed, expected)
  assert.is(loads, 1)
})

test('file with tags is parsed a second time, with the CloudFormation schema', () => {
  const loads = countYamlLoads(() => {
    YAML.parseWithCloudFormationTags(readFixture('resources/governance.yml'))
  })
  assert.is(loads, 2)
})

// ==========================================
// Errors
// ==========================================

test('broken YAML still throws the YAML error', () => {
  const broken = 'a:\n  b: [1, 2\nc: 3\n'
  let plainMessage = ''
  try {
    YAML.parse(broken)
  } catch (e) {
    plainMessage = e.message
  }
  assert.match(plainMessage, /YAMLException/)
  assert.throws(() => YAML.parseWithCloudFormationTags(broken), (err) => err.message === plainMessage)
})

test('a tag CloudFormation does not define still throws', () => {
  assert.throws(
    () => YAML.parseWithCloudFormationTags('a: !NotACloudFormationTag x\n'),
    /YAMLException: unknown tag !<!NotACloudFormationTag>/
  )
})

test('a syntax error in a file with tags reports the syntax error, not the tag', () => {
  const text = 'a: !Ref Topic\nb: [1, 2\nc: 3\n'
  assert.throws(
    () => YAML.parseWithCloudFormationTags(text),
    (err) => /YAMLException/.test(err.message) && !/unknown tag/.test(err.message)
  )
})

test.run()
