/* eslint-disable complexity */
/* eslint-disable dot-notation */
/* eslint-disable prettier/prettier */

import Generator from 'yeoman-generator';
import banner from './banner.js';
import { createMD4 } from 'hash-wasm';
import { compare } from 'compare-versions';
import { CERT_KEY_TYPES, isSharedCertificate, selfSignedCertificate } from './cert.js';
import { METADATA_KEYSTORE, MTLS_FILES, PASSWORDS_FILE, formatProperties, metadataKeystore, mtlsStores, parseProperties, randomPassword } from './keystores.js';

// Values of the tlsKeyExchange option.
const TLS_KEY_EXCHANGES = ['hybrid', 'pq-only', 'classical'];

const BOOLEAN_OPTION_NAMES = new Set([
  'arch',
  'https',
  'configureHttpIp',
  'ftp',
  'configureFtpIp',
  'mariadb',
  'crossLocale',
  'enableContentIndexing',
  'opensearchDashboards',
  'activemq',
  'activeMqCredentials',
  'smtp',
  'ldap',
  'windows',
  'startscript',
  'volumesscript',
  'dockerDesktop'
]);

function booleanOption(description) {
  return { type: String, required: false, description };
}

// Strip non-numeric suffixes (e.g. a '-preview' or '-RC' tag) so compare-versions accepts them
function semver(version) {
  return version ? version.replace(/-.*$/, '') : version;
}

// Addon catalog. An addon without `acsVersions` is offered for every ACS version;
// otherwise it is only offered for the versions listed, so each new ACS release
// must be added here explicitly for the version-restricted addons.
export const ALL_ADDONS = [
  {
    name: 'Google Docs 3.x',
    value: 'google-docs',
    checked: false
  },
  {
    name: 'JavaScript Console 0.7',
    value: 'js-console',
    checked: false
  },
  {
    name: 'Order of the Bee Support Tools 1.2.2.0',
    value: 'ootbee-support-tools',
    checked: false
  },
  {
    name: 'Share Site Creators 0.0.8',
    value: 'share-site-creators',
    checked: false
  },
  {
    name: 'Share Site Space Templates 1.1.4-SNAPSHOT',
    value: 'share-site-space-templates',
    checked: false
  },
  {
    name: 'Simple OCR 2.3.1 (for Alfresco 6.x)',
    value: 'simple-ocr',
    checked: false,
    acsVersions: ['6.1', '6.2']
  },
  {
    name: 'Alfresco OCR Transformer 1.0.0 (for Alfresco 7+)',
    value: 'alf-tengine-ocr',
    checked: false,
    acsVersions: ['7.0', '7.1', '7.2', '7.3', '7.4', '23.1', '23.2', '23.3', '23.4', '25.1', '25.2', '25.3', '26.1', '26.2', '26.3']
  },
  {
    name: 'ESign Cert 1.8.4',
    value: 'esign-cert',
    checked: false
  },
  {
    name: 'Edit with LibreOffice in Alfresco Share 0.3.0',
    value: 'share-online-edition',
    checked: false
  },
  {
    name: 'Alfresco PDF Toolkit 1.4.4',
    value: 'alfresco-pdf-toolkit',
    checked: false,
    acsVersions: ['6.1', '6.2', '7.0', '7.1', '7.2', '7.3', '7.4']
  }
];

// Addons available for a given ACS version, in catalog order.
export function addonsForVersion(acsVersion) {
  return ALL_ADDONS.filter(
    addon => !addon.acsVersions || addon.acsVersions.includes(acsVersion)
  );
}

/**
 * This module builds a Docker Compose template to use
 * Alfresco Repository and Search Services
*/
export default class AppGenerator extends Generator {

  constructor(args, opts) {
    super(args, opts);

    // Register all command-line options. Boolean values are accepted as optional
    // strings so both --flag and the documented --flag=true|false forms work.
    this.option('acsVersion', { type: String, description: 'ACS version (6.1, 6.2, 7.0, 7.1, 7.2, 7.3, 7.4, 23.1, 23.2, 23.3, 23.4, 25.1, 25.2, 25.3, 26.1, 26.2, 26.3)' });
    this.option('arch', booleanOption('Use ARCH64 Docker images for Apple Silicon (ACS 7.3+ only)'));
    this.option('ram', { type: String, description: 'RAM in GB available for Alfresco (minimum 16)' });
    this.option('https', booleanOption('Use HTTPS for Web Proxy'));
    this.option('proxyType', { type: String, description: 'Proxy type: nginx or traefik (ACS 26.1 and later)' });
    this.option('certKeyType', { type: String, description: 'Key of the self-signed HTTPS certificate: p384 (ECDSA P-384) or rsa3072 (for clients that need RSA)' });
    this.option('tlsKeyExchange', { type: String, description: 'TLS key exchange of the proxy with HTTPS: hybrid (post-quantum X25519MLKEM768 first, classical fallback), pq-only or classical' });
    this.option('serverName', { type: String, description: 'Server name (e.g., localhost, alfresco.com)' });
    this.option('password', { type: String, description: 'Admin user password' });
    this.option('port', { type: String, description: 'HTTP/HTTPS port' });
    this.option('configureHttpIp', booleanOption('Configure custom binding IP for HTTP'));
    this.option('httpBindingIp', { type: String, description: 'HTTP service binding IP address' });
    this.option('ftp', booleanOption('Enable FTP service (port 2121)'));
    this.option('configureFtpIp', booleanOption('Configure custom binding IP for FTP'));
    this.option('ftpBindingIp', { type: String, description: 'FTP service binding IP address' });
    this.option('mariadb', booleanOption('Use MariaDB instead of PostgreSQL'));
    this.option('crossLocale', booleanOption('Support multiple languages'));
    this.option('enableContentIndexing', booleanOption('Enable content indexing in documents'));
    this.option('searchType', { type: String, description: 'Search engine: alfresco (stock Search Services) or jeci (Solr 9 / Java 17 community fork with standalone trackers) (ACS 26.1); opensearch or jeci (ACS 26.2 and later)' });
    this.option('opensearchDashboards', booleanOption('Deploy OpenSearch Dashboards on port 5601 (ACS 26.2 and later, with the opensearch search backend only)'));
    this.option('solrHttpMode', { type: String, description: 'Alfresco-SOLR communication: http, https, or secret' });
    this.option('activemq', booleanOption('Enable Events service (ActiveMQ)'));
    this.option('activeMqCredentials', booleanOption('Use credentials for ActiveMQ'));
    this.option('activeMqUser', { type: String, description: 'ActiveMQ username' });
    this.option('activeMqPassword', { type: String, description: 'ActiveMQ password' });
    this.option('smtp', booleanOption('Enable SMTP service'));
    this.option('ldap', booleanOption('Enable LDAP service'));
    this.option('addons', { type: String, description: 'Comma-separated list of addon values (e.g., google-docs,js-console)' });
    this.option('windows', booleanOption('Use Docker-managed volumes (recommended for Windows)'));
    this.option('startscript', booleanOption('Generate start script'));
    this.option('volumesscript', booleanOption('Generate volume creation script for Linux'));
    this.option('dockerDesktop', booleanOption('Deprecated: retained for backwards compatibility, no longer affects Traefik configuration'));
    this.option('searchType', { type: String, description: 'Search engine for ACS 26.2 and later: opensearch (OpenSearch + batch-indexer) or jeci (Solr 9 community fork)' });
  }

  // Options to be chosen by the user
  prompting() {

    normalizeBooleanOptions(this.options);

    if (!this.options['skip-install-message']) {
      this.log(banner);
    }

    var commandProps = new Map();
    const self = this; // Make 'this' accessible in when functions

    const prompts = [
      {
        type: 'select',
        name: 'acsVersion',
        message: 'Which ACS version do you want to use?',
        choices: [ '6.1', '6.2', '7.0', '7.1', '7.2', '7.3', '7.4', '23.1', '23.2', '23.3', '23.4', '25.1', '25.2', '25.3', '26.1', '26.2', '26.3' ],
        default: '26.3'
      },
      {
        when: function (response) {
          var version = response.acsVersion || self.options.acsVersion;
          return compare(semver(version),'7.3', '>=') && compare(semver(version),'23', '<');
        },
        type: 'confirm',
        name: 'arch',
        message: 'Do you want to deploy Alfresco in ARCH64 computer (like Apple Silicon)?',
        default: false
      },
      {
        type: 'input',
        name: 'ram',
        message: 'How may GB RAM are available for Alfresco (16 is minimum required)?',
        default: '16'
      },
      {
        type: 'confirm',
        name: 'https',
        message: 'Do you want to use HTTPs for Web Proxy?',
        default: false
      },
      {
        when: function (response) {
          var version = response.acsVersion || self.options.acsVersion;
          return !!version && compare(semver(version), '26.1', '>=');
        },
        type: 'select',
        name: 'proxyType',
        message: 'Which proxy would you like to use?',
        choices: ['nginx', 'traefik'],
        default: 'nginx'
      },
      {
        when: function (response) {
          return response.https || self.options.https;
        },
        type: 'select',
        name: 'tlsKeyExchange',
        message: 'Which TLS key exchange should the proxy use?',
        choices: [
          { name: 'hybrid: post-quantum X25519MLKEM768 first, classical fallback for old clients', value: 'hybrid' },
          { name: 'pq-only: post-quantum hybrid groups and TLS 1.3 only (old clients fail)', value: 'pq-only' },
          { name: 'classical: no post-quantum group', value: 'classical' }
        ],
        default: 'hybrid'
      },
      {
        when: function (response) {
          return response.https || self.options.https;
        },
        type: 'select',
        name: 'certKeyType',
        message: 'Which key should the self-signed HTTPS certificate use?',
        choices: [
          { name: 'p384: ECDSA P-384', value: 'p384' },
          { name: 'rsa3072: RSA 3072, for clients that need RSA', value: 'rsa3072' }
        ],
        default: 'p384'
      },
      {
        when: function (response) {
          var version = response.acsVersion || self.options.acsVersion;
          return usesOpenSearchStack(version);
        },
        type: 'list',
        name: 'searchType',
        message: 'Which search engine would you like to use?',
        choices: [
          { name: 'OpenSearch + batch-indexer', value: 'opensearch' },
          { name: 'Jeci community fork (vanilla Solr 9 / Java 17, standalone trackers)', value: 'jeci' }
        ],
        default: 'opensearch'
      },
      {
        when: function (response) {
          var version = response.acsVersion || self.options.acsVersion;
          var search = response.searchType !== undefined ? response.searchType : self.options.searchType;
          // OpenSearch Dashboards is only meaningful for the opensearch backend,
          // which exists from ACS 26.2 onwards.
          return supportsOpenSearchDashboards(version) && search === 'opensearch';
        },
        type: 'confirm',
        name: 'opensearchDashboards',
        message: 'Do you want to use OpenSearch Dashboards (port 5601)?',
        default: false
      },
      {
        type: 'input',
        name: 'serverName',
        message: 'What is the name of your server?',
        default: 'localhost'
      },
      {
        type: 'input',
        name: 'password',
        message: 'Choose the password for your admin user',
        default: 'admin'
      },
      {
        when: function (response) {
          return response.https || self.options.https;
        },
        type: 'input',
        name: 'port',
        message: 'What HTTPs port do you want to use (all the services are using the same port)?',
        default: '443'
      },
      {
        when: function (response) {
          return !(response.https || self.options.https);
        },
        type: 'input',
        name: 'port',
        message: 'What HTTP port do you want to use (all the services are using the same port)?',
        default: '80'
      },
      {
        type: 'confirm',
        name: 'configureHttpIp',
        message: 'Do you want to specify a custom binding IP for HTTP?',
        default: false
      },
      {
        when: function (response) {
          const configureHttp = response.configureHttpIp !== undefined ? response.configureHttpIp : self.options.configureHttpIp;
          return configureHttp === true;
        },
        type: 'input',
        name: 'httpBindingIp',
        message: 'Enter the IP address to bind the HTTP service:',
        default: '0.0.0.0'
      },
      {
        type: 'confirm',
        name: 'ftp',
        message: 'Do you want to use FTP (port 2121)?',
        default: false
      },
      {
        when: function (response) {
          const ftpEnabled = response.ftp !== undefined ? response.ftp : self.options.ftp;
          return ftpEnabled === true;
        },
        type: 'confirm',
        name: 'configureFtpIp',
        message: 'Do you want to specify a custom binding IP for FTP?',
        default: false
      },
      {
        when: function (response) {
          const ftpEnabled = response.ftp !== undefined ? response.ftp : self.options.ftp;
          const configureFtp = response.configureFtpIp !== undefined ? response.configureFtpIp : self.options.configureFtpIp;
          return ftpEnabled === true && configureFtp === true;
        },
        type: 'input',
        name: 'ftpBindingIp',
        message: 'Enter the IP address to bind the FTP service:',
        default: '0.0.0.0'
      },
      {
        type: 'confirm',
        name: 'mariadb',
        message: 'Do you want to use MariaDB instead of PostgreSQL?',
        default: false
      },
      {
        type: 'confirm',
        name: 'crossLocale',
        message: 'Are you using different languages (this is the most common scenario)?',
        default: true
      },
      {
        type: 'confirm',
        name: 'enableContentIndexing',
        message: 'Do you want to search in the content of the documents?',
        default: true
      },
      {
        when: function (response) {
          var version = response.acsVersion || self.options.acsVersion;
          return version === '26.1';
        },
        type: 'select',
        name: 'searchType',
        message: 'Which search engine would you like to use?',
        choices: [
          { name: 'Alfresco Search Services (stock, Solr 6)', value: 'alfresco' },
          { name: 'Jeci community fork (vanilla Solr 9 / Java 17, standalone trackers)', value: 'jeci' }
        ],
        default: 'alfresco'
      },
      {
        when: function (response) {
          var version = response.acsVersion || self.options.acsVersion;
          var search = response.searchType !== undefined ? response.searchType : self.options.searchType;
          return version === '7.1' && search !== 'jeci';
        },
        type: 'select',
        name: 'solrHttpMode',
        message: 'Would you like to use HTTP, HTTPs or Shared Secret for Alfresco-SOLR communication?',
        choices: [ 'http', 'https', 'secret' ],
        default: 'http'
      },
      {
        when: function (response) {
          var version = response.acsVersion || self.options.acsVersion;
          var searchType = response.searchType !== undefined ? response.searchType : self.options.searchType;
          return compare(semver(version), '7.2', '>=') && searchType !== 'opensearch';
        },
        type: 'select',
        name: 'solrHttpMode',
        message: 'Would you like to use Shared Secret or HTTPs for Alfresco-SOLR communication?',
        choices: [ 'secret', 'https' ],
        default: 'secret'
      },
      {
        when: function (response) {
          var version = response.acsVersion || self.options.acsVersion;
          return compare(semver(version),'7.3', '>=');
        },
        type: 'confirm',
        name: 'activemq',
        message: 'Do you want to use the Events service (ActiveMQ)?',
        default: false
      },
      {
        when: function (response) {
          var version = response.acsVersion || self.options.acsVersion;
          var activemq = response.activemq !== undefined ? response.activemq : self.options.activemq;
          return compare(semver(version),'7.1', '>=') &&
                 activemq !== undefined &&
                 activemq &&
                 !requiresActiveMqCredentials(version);
        },
        type: 'confirm',
        name: 'activeMqCredentials',
        message: 'Do you want to use credentials for Events service (ActiveMQ)?',
        default: false
      },
      {
        when: function (response) {
          var version = response.acsVersion || self.options.acsVersion;
          var activeMqEnabled = response.activemq !== undefined ? response.activemq : self.options.activemq;
          var creds = requiresActiveMqCredentials(version) || response.activeMqCredentials || self.options.activeMqCredentials;
          return compare(semver(version),'7.1', '>=') && activeMqEnabled && creds;
        },
        type: 'input',
        name: 'activeMqUser',
        message: 'Choose the USERNAME for your ActiveMQ user',
        default: 'admin'
      },
      {
        when: function (response) {
          var version = response.acsVersion || self.options.acsVersion;
          var activeMqEnabled = response.activemq !== undefined ? response.activemq : self.options.activemq;
          var creds = requiresActiveMqCredentials(version) || response.activeMqCredentials || self.options.activeMqCredentials;
          return compare(semver(version),'7.1', '>=') && activeMqEnabled && creds;
        },
        type: 'input',
        name: 'activeMqPassword',
        message: 'Choose the PASSWORD for your ActiveMQ user',
        default: 'password'
      },
      {
        type: 'confirm',
        name: 'smtp',
        message: 'Do you want to create an internal SMTP server?',
        default: false
      },
      {
        type: 'confirm',
        name: 'ldap',
        message: 'Do you want to create an internal LDAP server?',
        default: false
      },
      {
        type: 'checkbox',
        name: 'addons',
        pageSize: 10,
        message: 'Select the addons to be installed:',
        choices: (answers) => addonsForVersion(answers.acsVersion),
      },
      {
        type: 'confirm',
        name: 'windows',
        message: 'Do you want Docker to manage volume storage (recommended when dealing with permission issues)?',
        default: false
      },
      {
        type: 'confirm',
        name: 'startscript',
        message: 'Do you want to use a start script?',
        default: false
      },
      {
        // Provide volumes permission script for Linux OS
        type: 'confirm',
        name: 'volumesscript',
        message: 'Do you want to get the script to create host volumes?',
        default: true
      }
    ];

    // Read options from command line parameters
    const filteredPrompts = [];
    prompts.forEach(function (prompt) {
      const option = this.options[prompt.name];
      if (option === undefined) {
        filteredPrompts.push(prompt);
      } else {
        commandProps[prompt.name] = normalize(option, prompt);
      }
    }, this);

    // Prompt only for parameters not passed by command line
    return this.prompt(filteredPrompts).then(props => {
      this.props = props;
      Object.assign(props, commandProps);
      applyDerivedDefaults(props);
    });

  }

  // Writes the self-signed HTTPS certificate of the proxy. A project that already has its own
  // certificate keeps it; a project with the pair that older versions shared gets a new one.
  // The leading underscore keeps Yeoman from running this method as a task.
  _writeCertificate() {
    const certPath = this.destinationPath('config/cert/localhost.cer');
    const keyPath = this.destinationPath('config/cert/localhost.key');
    const existing = this.fs.exists(certPath) && this.fs.exists(keyPath) ? this.fs.read(certPath) : null;
    this.certificateKept = existing !== null && !isSharedCertificate(existing);
    if (this.certificateKept) {
      return;
    }
    const { cert, key } = selfSignedCertificate({ serverName: this.props.serverName, keyType: this.props.certKeyType });
    this.fs.write(certPath, cert);
    this.fs.write(keyPath, key);
  }

  // Writes the keystores of the project and returns the values the templates need.
  // mTLS stores (solrHttpMode https): kept when keystores/passwords.properties has their passwords
  // and every file of the layout exists; otherwise a new CA and new stores are made. Stores without
  // a passwords file are the ones that older versions copied into every project.
  // Metadata keystore (ACS 7.0 and later): kept when it exists with its password. A new project
  // gets a new AES-256 keystore. An existing project without one keeps the keystore inside the
  // Repository image, because its data may be encrypted with that key.
  _writeKeystores() {
    const exists = (file) => this.fs.exists(this.destinationPath(file));
    const saved = exists(PASSWORDS_FILE) ? parseProperties(this.fs.read(this.destinationPath(PASSWORDS_FILE))) : {};
    const passwords = {};
    const settings = { sslStoreType: 'PKCS12', metadataKeystore: 'image', metadataPassword: '' };
    this.keystoreStatus = { mtls: 'none', metadata: 'none' };

    if (this.props.solrHttpMode === 'https') {
      const layout = this.props.searchType === 'jeci' ? 'jeci' : 'alfresco';
      const keep = saved['mtls.layout'] === layout &&
        ['keystore.password', 'truststore.password', 'browser.password'].every((k) => saved[k]) &&
        MTLS_FILES[layout].every(exists);
      if (keep) {
        Object.assign(passwords, {
          'mtls.layout': layout,
          'keystore.password': saved['keystore.password'],
          'truststore.password': saved['truststore.password'],
          'browser.password': saved['browser.password']
        });
        this.keystoreStatus.mtls = 'kept';
      } else {
        const replaced = MTLS_FILES[layout].some(exists);
        const { files, passwords: p } = mtlsStores({ searchType: layout, serverName: this.props.serverName });
        for (const [file, content] of Object.entries(files)) {
          this.fs.write(this.destinationPath(file), content);
        }
        Object.assign(passwords, {
          'mtls.layout': layout,
          'keystore.password': p.keystorePassword,
          'truststore.password': p.truststorePassword,
          'browser.password': p.browserPassword
        });
        this.keystoreStatus.mtls = replaced ? 'replaced' : 'new';
      }
      settings.sslKeystorePassword = passwords['keystore.password'];
      settings.sslTruststorePassword = passwords['truststore.password'];
      this.browserPassword = passwords['browser.password'];
    }

    if (compare(semver(this.props.acsVersion), '7.0', '>=')) {
      if (saved['metadata.password'] && exists(METADATA_KEYSTORE)) {
        passwords['metadata.password'] = saved['metadata.password'];
        this.keystoreStatus.metadata = 'kept';
      } else if (exists('docker-compose.yml')) {
        this.keystoreStatus.metadata = 'image';
      } else {
        passwords['metadata.password'] = randomPassword();
        this.fs.write(this.destinationPath(METADATA_KEYSTORE), metadataKeystore(passwords['metadata.password']));
        this.keystoreStatus.metadata = 'new';
      }
      if (passwords['metadata.password']) {
        settings.metadataKeystore = 'project';
        settings.metadataPassword = passwords['metadata.password'];
      }
    }

    if (Object.keys(passwords).length) {
      this.fs.write(this.destinationPath(PASSWORDS_FILE), formatProperties(passwords));
    }
    return settings;
  }

  // Generate boilerplate from "templates" folder
  async writing() {
    try {
      validateInputs(this.props);
    } catch (err) {
      this.log('Input validation error: ' + err.message);
      throw err;
    }
    this.copyDockerFiles();
    this.copyAddons();
    this.showWarnings();
    this.showServiceUrls();
  }

  /**
   * Copy Docker Compose, Dockerfiles, and config files
   * Adds error handling for file operations
   */
  async copyDockerFiles() {
    try {
      // Before the first await: showWarnings reads the status of the keystores.
      const keystores = this._writeKeystores();
      // Docker Compose environment variables values
      this.fs.copyTpl(
        this.templatePath(this.props.acsVersion + '/.env'),
        this.destinationPath('.env'),
        {
          serverName: this.props.serverName,
          bindIpFtp: this.props.ftpBindingIp,
          bindIpNginx: this.props.httpBindingIp
        }
      );
      // Copy Docker Compose applying configuration
      const ntlmHash = await computeHashPassword(this.props.password);
      this.fs.copyTpl(
        this.templatePath(this.props.acsVersion + '/docker-compose.yml'),
        this.destinationPath('docker-compose.yml'),
        {
          ram: getAvailableMemory(this.props),
          db: (this.props.mariadb ? 'mariadb' : 'postgres'),
          smtp: (this.props.smtp ? 'true' : 'false'),
          ldap: (this.props.ldap ? 'true' : 'false'),
          crossLocale: (this.props.crossLocale ? 'true' : 'false'),
          disableContentIndexing: (this.props.enableContentIndexing ? 'false' : 'true'),
          ocr: (this.props.addons.includes('simple-ocr') ? 'true' : 'false'),
          transformerocr: (this.props.addons.includes('alf-tengine-ocr') ? 'true' : 'false'),
          port: this.props.port,
          https: (this.props.https ? 'true' : 'false'),
          ftp: (this.props.ftp ? 'true' : 'false'),
          windows: (this.props.windows ? 'true' : 'false'),
          googledocs: (this.props.addons.includes('google-docs') ? 'true' : 'false'),
          serverName: this.props.serverName,
          searchType: this.props.searchType,
          solrHttpMode: this.props.solrHttpMode,
          secureComms: (this.props.solrHttpMode === 'http' ? 'none' : this.props.solrHttpMode),
          // Generate random password for Repo-SOLR secret communication method
          secretPassword: Math.random().toString(36).slice(2),
          password: ntlmHash,
          activemq: (this.props.activemq ? 'true' : 'false'),
          activeMqCredentials: (usesActiveMqCredentials(this.props) ? 'true' : 'false'),
          activeMqUser: this.props.activeMqUser,
          activeMqPassword: this.props.activeMqPassword,
          repository: (this.props.arch ? 'angelborroy' : 'alfresco'),
          proxyType: this.props.proxyType,
          tlsKeyExchange: this.props.tlsKeyExchange,
          searchType: this.props.searchType,
          opensearchDashboards: (this.props.opensearchDashboards ? 'true' : 'false'),
          ...keystores,
          sslCertAlias: (this.props.searchType === 'jeci' ? 'alfresco' : 'ssl.repo'),
        }
      );
      // Copy Docker Image for Repository applying configuration
      this.fs.copyTpl(
        this.templatePath('images/alfresco/Dockerfile'),
        this.destinationPath('alfresco/Dockerfile'),
        {
          ocr: (this.props.addons.includes('simple-ocr') ? 'true' : 'false'),
          ftp: (this.props.ftp ? 'true' : 'false'),
          acsVersion: this.props.acsVersion,
          restoreUser: (compare(semver(this.props.acsVersion), '6.1', '>') ? 'true' : 'false'),
          repository: (this.props.arch && this.props.acsVersion === '7.3' ? 'angelborroy' : 'alfresco')
        }
      );
      this.fs.copyTpl(
        this.templatePath('images/alfresco/modules'),
        this.destinationPath('alfresco/modules')
      );
      // Copy Docker Image for Share applying configuration
      this.fs.copyTpl(
        this.templatePath('images/share'),
        this.destinationPath('share'),
        {
          port: this.props.port,
          https: (this.props.https ? 'true' : 'false'),
          googledocs: (this.props.addons.includes('google-docs') ? 'true' : 'false'),
          acsVersion: this.props.acsVersion,
          repository: (this.props.arch && this.props.acsVersion === '7.3'  ? 'angelborroy' : 'alfresco'),
          serverName: this.props.serverName
        }
      );
      // Copy Docker Image for Search applying configuration.
      // OpenSearch uses its upstream image directly - no local Dockerfile needed.
      if (this.props.searchType !== 'jeci' && this.props.searchType !== 'opensearch') {
        this.fs.copyTpl(
          this.templatePath('images/search'),
          this.destinationPath('search'),
          {
            repository: (this.props.arch ? 'angelborroy' : 'alfresco')
          }
        );
      }
      // Copy Proxy Configuration (nginx.conf for nginx, nginx.htpasswd for both nginx and Traefik)
      this.fs.copyTpl(
        this.templatePath('images/config/nginx'),
        this.destinationPath('config'),
        {
          port: this.props.port,
          https: (this.props.https ? 'true' : 'false'),
          tlsKeyExchange: this.props.tlsKeyExchange,
          solrHttps: (this.props.solrHttpMode === 'https' ? 'true' : 'false'),
          ldap: (this.props.ldap ? 'true' : 'false'),
          searchType: this.props.searchType,
          controlCenter: (supportsControlCenter(this.props.acsVersion) ? 'true' : 'false')
        }
      );
      if (this.props.https) {
        this._writeCertificate();
      }
      // Traefik reads its certificate and TLS options from a file provider
      if (this.props.https && this.props.proxyType === 'traefik') {
        this.fs.copyTpl(
          this.templatePath('images/config/traefik/tls.yml'),
          this.destinationPath('config/traefik-tls.yml'),
          { tlsKeyExchange: this.props.tlsKeyExchange }
        );
      }
      // ActiveMQ
      if (!this.props.activemq && compare(semver(this.props.acsVersion), '7.4', '<')) {
        this.fs.copy(
          this.templatePath('addons/jars/activemq-broker-*.jar'),
          this.destinationPath('alfresco/modules/jars')
        );
      }
      if (this.props.startscript) {
        this.fs.copyTpl(
          this.templatePath('scripts/start.sh'),
          this.destinationPath('start.sh'),
          {
            port: this.props.port,
            serverName: this.props.serverName,
            https: (this.props.https ? 'true' : 'false')
          }
        );
      }
      if (this.props.volumesscript) {
        this.fs.copyTpl(
          this.templatePath('scripts/create_volumes.sh'),
          this.destinationPath('create_volumes.sh'),
          {
            searchType: this.props.searchType
          }
        );
      }
    } catch (err) {
      this.log('Error copying Docker files: ' + err.message);
    }
  }

  /**
   * Copy selected addons to their destinations
   * Adds error handling for file operations
   */
  copyAddons() {
    const ADDON_COPY_MAP = [
      {
        name: 'js-console',
        condition: (props) => props.addons.includes('js-console') && !props.addons.includes('ootbee-support-tools'),
        actions: [
          { src: 'addons/amps/javascript-console-repo-*.amp', dest: 'alfresco/modules/amps' },
          { src: 'addons/amps_share/javascript-console-share-*.amp', dest: 'share/modules/amps' }
        ]
      },
      {
        name: 'ootbee-support-tools',
        condition: (props) => props.addons.includes('ootbee-support-tools'),
        actions: [
          { src: 'addons/amps/support-tools-repo-*.amp', dest: 'alfresco/modules/amps' },
          { src: 'addons/amps_share/support-tools-share-*.amp', dest: 'share/modules/amps' }
        ]
      },
      {
        name: 'share-site-creators',
        condition: (props) => props.addons.includes('share-site-creators'),
        actions: [
          { src: 'addons/amps/share-site-creators-repo-*.amp', dest: 'alfresco/modules/amps' },
          { src: 'addons/amps_share/share-site-creators-share-*.amp', dest: 'share/modules/amps' }
        ]
      },
      {
        name: 'share-site-space-templates',
        condition: (props) => props.addons.includes('share-site-space-templates'),
        actions: [
          { src: 'addons/amps/share-site-space-templates-repo-*.amp', dest: 'alfresco/modules/amps' }
        ]
      },
      {
        name: 'simple-ocr',
        condition: (props) => props.addons.includes('simple-ocr'),
        actions: [
          { src: 'addons/jars/simple-ocr-repo-*.jar', dest: 'alfresco/modules/jars' },
          { src: 'addons/jars_share/simple-ocr-share-*.jar', dest: 'share/modules/jars' },
          { src: 'addons/ocrmypdf', dest: 'ocrmypdf' },
          { src: 'images/alfresco/bin', dest: 'alfresco/bin' },
          { src: 'images/alfresco/ssh', dest: 'alfresco/ssh' }
        ]
      },
      {
        name: 'alf-tengine-ocr',
        condition: (props) => props.addons.includes('alf-tengine-ocr'),
        actions: [
          { src: 'addons/alfresco-tengine-ocr/embed-metadata-action-*.jar', dest: 'alfresco/modules/jars' }
        ]
      },
      {
        name: 'esign-cert',
        condition: (props) => props.addons.includes('esign-cert'),
        actions: [
          { src: 'addons/amps/esign-cert-repo-*.amp', dest: 'alfresco/modules/amps' },
          { src: 'addons/amps_share/esign-cert-share-*.amp', dest: 'share/modules/amps' }
        ]
      },
      {
        name: 'share-online-edition',
        condition: (props) => props.addons.includes('share-online-edition'),
        actions: [
          { src: 'addons/amps_share/zk-libreoffice-addon-share*.amp', dest: 'share/modules/amps' }
        ]
      },
      {
        name: 'alfresco-pdf-toolkit',
        condition: (props) => props.addons.includes('alfresco-pdf-toolkit'),
        actions: [
          {
            src: (props) => props.acsVersion.startsWith('7') ? 'addons/amps/pdf-toolkit-repo-1.4.4-ACS-7*.amp' : 'addons/amps/pdf-toolkit-repo-1.4.4-SNAPSHOT*.amp',
            dest: 'alfresco/modules/amps'
          },
          { src: 'addons/amps_share/pdf-toolkit-share*.amp', dest: 'share/modules/amps' }
        ]
      }
    ];

    try {
      for (const addon of ADDON_COPY_MAP) {
        if (addon.condition(this.props)) {
          for (const action of addon.actions) {
            const src = typeof action.src === 'function' ? action.src(this.props) : action.src;
            this.fs.copy(
              this.templatePath(src),
              this.destinationPath(action.dest)
            );
          }
        }
      }
    } catch (err) {
      this.log('Error copying addon files: ' + err.message);
    }
  }

  /**
   * Show warnings and informational messages
   */
  showWarnings() {
    if (this.props.searchType === 'jeci') {
      this.log('\n   ---------------------------------------------------------------\n' +
        '   NOTE: You selected Jeci community fork (vanilla Apache Solr 9 / \n' +
        '   Java 17), the community fork of Alfresco Search Services \n' +
        '   maintained by Jeci. It is not affiliated with Hyland. \n\n' +
        '   The search tier runs as TWO services: "solr" (query + index \n' +
        '   storage) and "trackers" (the standalone indexing trackers). \n' +
        '   Communication with the Repository uses ' + this.props.solrHttpMode + '. \n\n' +
        '   Both services use published images, so no local build is needed: \n' +
        '   jeci/pristy-search-services and jeci/pristy-indexing-trackers. \n' +
        '   Pick a version with JECI_SEARCH_TAG / JECI_TRACKERS_TAG \n' +
        '   in .env. \n\n' +
        '   Repository admin actions (SUMMARY / REPORT, used by OOTBee \n' +
        '   Support Tools) need the optional solr9 Repository subsystem, \n' +
        '   which this generator does not deploy. Search itself is unaffected. \n' +
        '   https://gitlab.com/pristy-oss/pristy-search-services \n' +
        '   ---------------------------------------------------------------\n');
    }
    if (this.props.opensearchDashboards) {
      this.log('\n   ---------------------------------------------------------------\n' +
        '   NOTE: You selected OpenSearch Dashboards. \n' +
        '   It is available at http://' + this.props.serverName + ':5601 with no \n' +
        '   authentication (the security plugin is disabled), so it must not be \n' +
        '   exposed to untrusted networks. \n' +
        '   Restrict access with a firewall rule or bind it to a private IP. \n' +
        '   ---------------------------------------------------------------\n');
    }
    if (this.props.addons.includes('share-site-creators')) {
      this.log('\n   ---------------------------------------------------\n' +
        '   WARNING: You selected the addon share-site-creators. \n' +
        '   Remember to add any user to group GROUP_SITE_CREATORS \n' +
        '   ---------------------------------------------------\n');
    }
    if (this.props.https) {
      const proxyName = this.props.proxyType === 'traefik' ? 'Traefik' : 'NGINX';
      this.log('\n   ---------------------------------------------------------------\n' +
        `   WARNING: You selected HTTPs for the ${proxyName} Web Proxy. \n` +
        (this.certificateKept
          ? '   The certificate in config/cert was kept. \n'
          : '   A new self-signed certificate for this project was written to \n' +
            '   config/cert/localhost.cer and localhost.key. \n') +
        '   Browsers do not trust it: replace both files with your own \n' +
        '   certificate for production. \n' +
        '   ---------------------------------------------------------------\n');
    }
    if (this.props.proxyType === 'traefik') {
      this.log('\n   ---------------------------------------------------------------\n' +
        '   NOTE: You selected Traefik as the Web Proxy. \n' +
        '   Traefik dashboard is available at http://localhost:8888 \n' +
        '   All routing is configured via Docker labels on each service. \n' +
        '   SOLR API endpoints are protected to prevent unauthorized access. \n' +
        '   ---------------------------------------------------------------\n');

    }
    if (this.props.solrHttpMode === 'https') {
      const mtls = {
        kept: '   The mTLS keystores in the keystores folder were kept. \n',
        replaced: '   New mTLS keystores replaced the ones in the keystores folder: \n' +
          '   a new CA, ECDSA P-384 keys and random passwords. \n',
        new: '   New mTLS keystores were written to the keystores folder: \n' +
          '   a new CA, ECDSA P-384 keys and random passwords. \n'
      }[this.keystoreStatus.mtls];
      this.log('\n   ---------------------------------------------------------------\n' +
        '   NOTE: You selected HTTPs communication for Alfresco-Solr. \n' +
        mtls +
        '   The passwords are in keystores/passwords.properties. Keep that file \n' +
        '   private. Import keystores/client/browser.p12 in your browser to \n' +
        '   reach the Solr admin UI (password: browser.password). \n' +
        '   ---------------------------------------------------------------\n');
    }
    if (this.keystoreStatus.metadata === 'image') {
      this.log('\n   ---------------------------------------------------------------\n' +
        '   WARNING: This project already exists, so the Repository keeps \n' +
        '   the metadata encryption key of the Alfresco image (DESede). \n' +
        '   That key is the same in every installation. New projects get \n' +
        '   their own AES-256 key in keystores/metadata/keystore. \n' +
        '   Do not change the key of a Repository that has data: it cannot \n' +
        '   read encrypted properties without the old key. \n' +
        '   ---------------------------------------------------------------\n');
    }
    if (this.props.addons.includes('alf-tengine-ocr')) {
      this.log('\n   ---------------------------------------------------------------\n' +
        '   NOTE: You selected to use Alfresco OCR Transformer 1.0.0 (for Alfresco 7+). \n' +
        '   Default Docker Image (angelborroy/alfresco-tengine-ocr:1.0.0) only includes support for English. \n' +
        '   You may replace this in docker-compose.yml by "angelborroy/alfresco-tengine-ocr:1.0.0-deu-fra-spa-ita" \n' +
        '   to provide support for English, German, French, Spanish and Italian. \n' +
        '   Or you may build your customized Docker Image using https://github.com/aborroy/alf-tengine-ocr/tree/master/ats-transformer-ocr \n' +
        '   ---------------------------------------------------------------\n');
    }
    if (this.props.addons.includes('share-online-edition')) {
      this.log('\n   ---------------------------------------------------\n' +
        '   WARNING: You selected the addon share-online-edition. \n' +
        '   Remember to register required protocol in your client computer. \n' +
        '   Check https://github.com/zylklab/alfresco-share-online-edition-addon#registering-the-protocols \n' +
        '   ---------------------------------------------------\n');
    }
  }

  /**
   * Show service URLs and startup info
   */
  showServiceUrls() {
    let protocol = this.props.https ? 'https://' : 'http://';
    let port = Number(this.props.port) !== 80 && Number(this.props.port) !== 443 ? ':' + this.props.port : '';
    // OpenSearch Dashboards is published directly on 5601, bypassing the Web Proxy,
    // so it is always plain HTTP on that port.
    let dashboardsUrl = this.props.opensearchDashboards
      ? `   * OpenSearch Dashboards: http://${this.props.serverName}:5601\n`
      : '';
    this.log('\n---------------------------------------------------\n' +
      'STARTING ALFRESCO\n\n' +
      'Start Alfresco using the command "docker compose up"\n' +
      'Once the plaform is ready, you will find a line similar to the following one in the terminal:\n' +
      'alfresco-1 | org.apache.catalina.startup.Catalina.start Server startup in [NNNNN] milliseconds\n\n' +
      'SERVICE URLs\n\n' +
      `   * UI: ${protocol}${this.props.serverName}${port}/\n` +
      `   * Legacy UI (users & groups management): ${protocol}${this.props.serverName}${port}/share\n` +
      `   * Repository (REST API): ${protocol}${this.props.serverName}${port}/alfresco\n` +
      dashboardsUrl + '\n' +
      'Remember to use as credentials: \n\n' +
      '   * username: admin \n' +
      `   * password: ${this.props.password}\n\n` +
      '---------------------------------------------------\n');
  }
};

// Convert parameter string value to boolean value
function normalize(option, prompt) {

  if (prompt.type === 'confirm') {
    return normalizeBooleanOption(prompt.name, option);
  }

  // Fix acsVersion value type
  if (prompt.name === 'acsVersion') {
    option = String(option);
  }

  // Handle checkbox (array) type - convert comma-separated string to array
  if (prompt.type === 'checkbox' && typeof option === 'string') {
    if (option === '') {
      return [];
    }
    return option.split(',').map(s => s.trim()).filter(s => s.length > 0);
  }

  return option;

}

function normalizeBooleanOptions(options) {
  for (const name of BOOLEAN_OPTION_NAMES) {
    if (options[name] !== undefined) {
      options[name] = normalizeBooleanOption(name, options[name]);
    }
  }
}

function normalizeBooleanOption(name, option) {
  if (typeof option === 'boolean') {
    return option;
  }

  if (typeof option === 'string') {
    const value = option.trim().toLowerCase();
    if (value === '' || value === 'true') {
      return true;
    }
    if (value === 'false') {
      return false;
    }
  }

  throw new Error(`Option --${name} must be true or false.`);
}

function requiresActiveMqCredentials(acsVersion) {
  return !!acsVersion && compare(semver(acsVersion), '26.1', '>=');
}

// OpenSearch Dashboards rides along with the opensearch search backend, which is
// only available from ACS 26.2.
function supportsOpenSearchDashboards(acsVersion) {
  return !!acsVersion && compare(semver(acsVersion), '26.2', '>=');
}

// From ACS 26.2, stock Alfresco Search Services (Solr 6) is gone: the search backends
// are opensearch (default) and jeci.
function usesOpenSearchStack(acsVersion) {
  return !!acsVersion && compare(semver(acsVersion), '26.2', '>=');
}

// Alfresco Control Center (/admin) is part of the templates from ACS 26.3.
function supportsControlCenter(acsVersion) {
  return !!acsVersion && compare(semver(acsVersion), '26.3', '>=');
}

function usesActiveMqCredentials(props) {
  return !!props.activemq && (requiresActiveMqCredentials(props.acsVersion) || !!props.activeMqCredentials);
}

function applyDerivedDefaults(props) {
  // Search engine.
  // ACS 26.2 and later dropped stock Alfresco Search Services (Solr 6): the only backends
  // are opensearch (default) and jeci. All other versions default to stock 'alfresco',
  // with jeci also selectable on 26.1.
  if (usesOpenSearchStack(props.acsVersion)) {
    if (props.searchType !== 'jeci' && props.searchType !== 'opensearch') {
      props.searchType = 'opensearch';
    }
  } else if (props.searchType === 'jeci' && props.acsVersion !== '26.1') {
    props.searchType = 'alfresco';
  } else if (props.searchType !== 'jeci') {
    // opensearch needs 26.2 or later; any non-jeci value elsewhere falls back to stock.
    props.searchType = 'alfresco';
  }

  // The Jeci fork (Solr 9 / standalone trackers) supports shared secret and mTLS,
  // but not plain http, so anything else falls back to 'secret'.
  if (props.searchType === 'jeci' && props.solrHttpMode !== 'https') {
    props.solrHttpMode = 'secret';
  }

  // OpenSearch does not use Solr communication; default solrHttpMode to avoid undefined.
  if (props.searchType === 'opensearch') {
    props.solrHttpMode = props.solrHttpMode || 'none';
  }

  // OpenSearch Dashboards is an optional companion of the opensearch backend
  // (ACS 26.2+); it has no meaning for any other version or search engine.
  if (!supportsOpenSearchDashboards(props.acsVersion) || props.searchType !== 'opensearch') {
    props.opensearchDashboards = false;
  } else {
    props.opensearchDashboards = !!props.opensearchDashboards;
  }

  if (props.activemq && requiresActiveMqCredentials(props.acsVersion)) {
    props.activeMqCredentials = true;
  }

  if (usesActiveMqCredentials(props)) {
    props.activeMqUser = props.activeMqUser || 'admin';
    props.activeMqPassword = props.activeMqPassword || 'password';
  }

  // Default to nginx for all versions (only 26.1 and later can select traefik)
  props.proxyType = props.proxyType || 'nginx';

  // The key exchange only applies to HTTPS; hybrid is the default.
  props.tlsKeyExchange = props.tlsKeyExchange || 'hybrid';
  props.certKeyType = props.certKeyType || 'p384';

  // Retain deprecated dockerDesktop option for backwards compatibility
  if (props.dockerDesktop === undefined) {
    props.dockerDesktop = false;
  }
}

// Calculate available memory for Repository, SOLR and Share
function getAvailableMemory(props) {

  var ram = (props.ram - 1) * 1024;

  // Content app and Proxy required RAM
  ram = ram - 256 - 128;

  if (props.acsVersion === '6.2') {
    ram -= 2048;
  }

  if (props.smtp) {
    ram -= 128;
  }
  if (props.ldap) {
    ram -= 256;
  }
  if (props.ocr) {
    ram -= 512;
  }
  // The Jeci fork adds a standalone trackers service (fixed 512m).
  if (props.searchType === 'jeci') {
    ram -= 512;
  }
  if (props.searchType === 'opensearch') {
    ram -= 2048;
  }
  // OpenSearch Dashboards runs with a fixed 1g limit.
  if (props.opensearchDashboards) {
    ram -= 1024;
  }
  return ram;

}

// Compute NTLMv1 MD4 Hash for Alfresco DB
async function computeHashPassword(password) {
  const md4 = await createMD4();
  md4.init();
  md4.update(Buffer.from(password, 'utf16le'));
  return md4.digest('hex');
}

// Add input validation for RAM, port, and password
function validateInputs(props) {
  if (isNaN(props.ram) || props.ram < 16) {
    throw new Error('RAM must be a number and at least 16 GB.');
  }
  if (props.searchType === 'opensearch' && props.mariadb) {
    throw new Error('OpenSearch search backend is only supported with PostgreSQL database.');
  }
  if (isNaN(props.port) || props.port < 1 || props.port > 65535) {
    throw new Error('Port must be a valid number between 1 and 65535.');
  }
  if (!props.password || props.password.length < 4) {
    throw new Error('Password must be at least 4 characters long.');
  }
  if (!TLS_KEY_EXCHANGES.includes(props.tlsKeyExchange)) {
    throw new Error('tlsKeyExchange must be one of: ' + TLS_KEY_EXCHANGES.join(', ') + '.');
  }
  if (!CERT_KEY_TYPES.includes(props.certKeyType)) {
    throw new Error('certKeyType must be one of: ' + CERT_KEY_TYPES.join(', ') + '.');
  }
}
