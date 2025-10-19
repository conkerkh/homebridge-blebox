var os = require('os');
var communication = require("./../common/communication");
var bleboxCommands = require("./../common/bleboxCommands");
var getBleBoxAccessoryWrapperFactories = require("./../blebox")

class BleBoxPlatform {
    constructor(homebridge, log, config, api) {
        this.log = log;
        this.config = config;
        this.startNextScanDelayInMin = Number(this.config["NEXT_SCAN_DELAY_IN_MIN"]) || 0;
        this.additionalSubnets = this.config["SUBNET"] || [];
        this.ipList = [];
        this.scanNextIpDelayInMs = 100;
        this.accessoriesWrapperList = [];
        this.accessoriesWrapperObj = {};
        this.homebridge = homebridge;
        this.api = api;

        this.prepareIpListToScan();

        this.api.on('didFinishLaunching', function () {
            this.startSearching();
        }.bind(this));
    }

    // Implement for DynamicPlatformPlugin
    configureAccessory(accessory) {
        const bleboxContext = accessory.context.blebox;
        const deviceType = bleboxContext.device.type || bleboxContext.type || "";
        const accessoryWrapperFactory = getBleBoxAccessoryWrapperFactories(deviceType.toLowerCase(), bleboxContext, accessory.services);
        if (accessoryWrapperFactory) {
            const accessoryWrapper = accessoryWrapperFactory.restore(accessory, this.log, this.api);
            this.addAccessoryWrapper(accessoryWrapper, false);
        } else {
            this.log(JSON.stringify(accessory.context))
            this.api.unregisterPlatformAccessories("homebridge-blebox", "BleBoxPlatform", [accessory]);
        }
    };

    // Implement for StaticPlatformPlugin
    accessories(callback) {
        var accessoriesList = [];
        for (var i = 0; i < this.accessoriesWrapperList.length; i++) {
            accessoriesList.push(this.accessoriesWrapperList[i].getAccessory());
        }
        callback(accessoriesList);
    };

    prepareIpListToScan() {
        this.log("Preparing IP list for BleBox device discovery...");
        
        // Scan local network interfaces
        var interfaces = os.networkInterfaces();
        for (var i in interfaces) {
            for (var j in interfaces[i]) {
                var netInterface = interfaces[i][j];
                if (netInterface.family === 'IPv4' && !netInterface.internal) {
                    this.log("Adding IPs from local network interface %s (%s/%s)", i, netInterface.address, netInterface.netmask);
                    this.addIpsFromInterface(netInterface);
                    break;
                }
            }
        }
        
        // Scan additional configured subnets
        if (this.additionalSubnets && this.additionalSubnets.length > 0) {
            this.log("Additional subnets configured: %s", this.additionalSubnets.join(', '));
            this.addIpsFromAdditionalSubnets();
        }
        
        this.log("Total IP addresses to scan: %s", this.ipList.length);
    };

    addIpsFromInterface(netInterface) {
        var maskArray = netInterface.netmask.split('.', 4);
        var maskBitsCount = 0;
        for (var i in maskArray) {
            var maskNode = Number(maskArray[i]);
            maskBitsCount += (((maskNode >>> 0).toString(2)).match(/1/g) || []).length;
        }
        if (maskBitsCount > 16 && maskBitsCount < 32) {
            var ipNumber = this.ipStringToNumber(netInterface.address);
            if (ipNumber) {
                var firstPossibleIpNumber = ipNumber & ((-1 << (32 - maskBitsCount))); //network address
                var lastPossibleIpNumber = firstPossibleIpNumber + Math.pow(2, (32 - maskBitsCount)) - 1; // broadcast address

                var possibleIpAddressesCount = lastPossibleIpNumber - firstPossibleIpNumber;
                // add all addresses except network and broadcast
                for (var j = 1; j < possibleIpAddressesCount; j++) {
                    var currentIpNumber = firstPossibleIpNumber + j;
                    var currentIpString = this.ipNumberToString(currentIpNumber);
                    if (this.ipList.indexOf(currentIpString) === -1) {
                        this.ipList.push(currentIpString);
                    }
                }
            }
        }
    };

    addIpsFromAdditionalSubnets() {
        if (!Array.isArray(this.additionalSubnets)) {
            return;
        }
        
        for (var i = 0; i < this.additionalSubnets.length; i++) {
            var subnet = this.additionalSubnets[i];
            if (typeof subnet === 'string' && subnet.includes('/')) {
                this.addIpsFromCidrSubnet(subnet);
            }
        }
    };

    addIpsFromCidrSubnet(cidr) {
        var parts = cidr.split('/');
        if (parts.length !== 2) {
            this.log("Invalid CIDR notation: %s", cidr);
            return;
        }
        
        var networkIp = parts[0];
        var maskBits = parseInt(parts[1]);
        
        if (maskBits < 8 || maskBits > 30) {
            this.log("Unsupported subnet mask /%s for %s. Supported range is /8 to /30", maskBits, cidr);
            return;
        }
        
        var ipNumber = this.ipStringToNumber(networkIp);
        if (!ipNumber) {
            this.log("Invalid IP address in CIDR notation: %s", cidr);
            return;
        }
        
        var firstPossibleIpNumber = ipNumber & ((-1 << (32 - maskBits))); //network address
        var lastPossibleIpNumber = firstPossibleIpNumber + Math.pow(2, (32 - maskBits)) - 1; // broadcast address
        var possibleIpAddressesCount = lastPossibleIpNumber - firstPossibleIpNumber;
        
        this.log("Adding IPs from subnet %s (/%s)", cidr, maskBits);
        
        // add all addresses except network and broadcast
        for (var j = 1; j < possibleIpAddressesCount; j++) {
            var currentIpNumber = firstPossibleIpNumber + j;
            var currentIpString = this.ipNumberToString(currentIpNumber);
            if (this.ipList.indexOf(currentIpString) === -1) {
                this.ipList.push(currentIpString);
            }
        }
        
        this.log("Added %s IP addresses from subnet %s", possibleIpAddressesCount - 1, cidr);
    };

    // Helper function to convert IP string to number
    ipStringToNumber(ipString) {
        var split = ipString.split('.', 4);
        if (split.length === 4) {
            var myInt = (
                parseFloat(split[0] * 16777216)    /* 2^24 */
                + parseFloat(split[1] * 65536)        /* 2^16 */
                + parseFloat(split[2] * 256)        /* 2^8  */
                + parseFloat(split[3])
            );
            return myInt;
        }
        return null;
    };

    // Helper function to convert number to IP string
    ipNumberToString(ipNumber) {
        var byte1 = (ipNumber >>> 24);
        var byte2 = (ipNumber >>> 16) & 255;
        var byte3 = (ipNumber >>> 8) & 255;
        var byte4 = ipNumber & 255;
        return (byte1 + '.' + byte2 + '.' + byte3 + '.' + byte4);
    };

    startSearching() {
        this.log("Searching blebox devices started!");
        this.sendSearchRequest(0);
    };

    sendSearchRequest(index) {
        (function (index) {
            var ipAddress = this.ipList[index];
            if (ipAddress) {
                var self = this;
                console.log("Checking ip: %s", ipAddress);
                communication.send(bleboxCommands.getDeviceState, ipAddress, {
                    onSuccess: function (deviceInfo) {
                        if (deviceInfo) {
                            deviceInfo = deviceInfo.device || deviceInfo;
                            if (deviceInfo.id && deviceInfo.type) {
                                deviceInfo.ip = ipAddress;
                                var accessoryWrapperObj = self.accessoriesWrapperObj[deviceInfo.id];
                                if (!accessoryWrapperObj) {
                                    self.checkSpecificStateAndAddAccessory(deviceInfo)
                                } else {
                                    accessoryWrapperObj.updateDeviceInfo(deviceInfo);
                                }
                            }
                        }
                        self.checkIfSearchIsFinishedAndScheduleNext(index);
                    }, onError: function () {
                        self.checkIfSearchIsFinishedAndScheduleNext(index);
                    }
                });
            }
        }).call(this, index);

        index++;
        if (index < this.ipList.length) {
            setTimeout(this.sendSearchRequest.bind(this, index), this.scanNextIpDelayInMs);
        }
    };

    checkIfSearchIsFinishedAndScheduleNext(index) {
        if (index >= this.ipList.length - 1) {
            this.log("Searching blebox devices finished!");
            if (this.startNextScanDelayInMin) { //if defined and different than 0
                var startNextScanDelayInMs = this.startNextScanDelayInMin * 60 * 1000;
                setTimeout(this.startSearching.bind(this), startNextScanDelayInMs);
            }
        }
    };

    createAndAddAccessoryWrapper(accessoryWrapperFactory, deviceInfo, stateInfo) {
        if (deviceInfo && stateInfo) {
            var uuid = this.homebridge.hap.uuid.generate(accessoryWrapperFactory.type + deviceInfo.ip);
            var accessory = new this.homebridge.platformAccessory(deviceInfo.deviceName, uuid);
            var accessoryWrapper = accessoryWrapperFactory.create(accessory, this.log, this.api, deviceInfo, stateInfo);
            this.addAccessoryWrapper(accessoryWrapper, true);
        }
    };

    checkSpecificStateAndAddAccessory(deviceInfo) {
        var ipAddress = deviceInfo.ip;
        var self = this;
        var deviceType = deviceInfo.type.toLowerCase();
        let accessoryWrapperFactory = getBleBoxAccessoryWrapperFactories(deviceType);
        if (accessoryWrapperFactory) {
            communication.send(accessoryWrapperFactory.checkStateCommand, ipAddress, {
                onSuccess: function (stateInfo) {
                    // when we have state info we should check if we should use different wrapper (e.g. for wlightbox we could use single channel variant)
                    accessoryWrapperFactory = getBleBoxAccessoryWrapperFactories(deviceType, stateInfo);
                    self.createAndAddAccessoryWrapper(accessoryWrapperFactory, deviceInfo, stateInfo);
                }
            })
        } else {
            this.log("Unknown device type: %s", deviceType);
        }
    };

    addAccessoryWrapper(accessoryWrapper, register) {
        if (accessoryWrapper && this.accessoriesWrapperList.length < 98) { // we cannot have more than 98 devices
            this.accessoriesWrapperList.push(accessoryWrapper);
            this.accessoriesWrapperObj[accessoryWrapper.getAccessory().context.blebox.device.id] = accessoryWrapper;
            if (register) {
                this.api.registerPlatformAccessories("homebridge-blebox", "BleBoxPlatform", [accessoryWrapper.getAccessory()]);
                this.log("Added new accessory %s!", accessoryWrapper.type);
            } else {
                this.log("Restored accessory %s!", accessoryWrapper.type);
            }
            this.log("Now we have: %s", this.accessoriesWrapperList.length);
        }
    };
}

module.exports = BleBoxPlatform;