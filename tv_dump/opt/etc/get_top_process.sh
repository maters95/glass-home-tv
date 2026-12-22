#get top process shell script by bj8201.kim

#!/bin/sh

#################################################################################
#top - 09:50:46 up 57 min,  0 users,  load average: 23.23, 23.79, 23.81
#Tasks: 309 total,   1 running, 306 sleeping,   2 stopped,   0 zombie
#Cpu(s):  3.4%us,  4.5%sy,  0.0%ni, 91.8%id,  0.0%wa,  0.0%hi,  0.3%si,  0.0%st
#Mem:   1866600k total,  1453168k used,   413432k free,    99192k buffers
#Swap:  1023996k total,        0k used,  1023996k free,   255640k cached
#
#  PID USER      PR  NI  VIRT  RES  SHR S %CPU %MEM    TIME+  COMMAND
#  486 root      20   0  330m  21m 9220 S 16.9  1.2  10:09.12 tvs-daemon
#  743 pulse      9 -11 94208 4692 2816 S 11.7  0.3   6:26.70 pulseaudio
#  285 app       20   0  321m  33m  16m S  3.8  1.8   3:01.03 tv-viewer
# 3949 root      20   0     0    0    0 S  3.5  0.0   1:37.26 kworker/0:0
# 8590 root      20   0  3244 1252  888 R  2.1  0.1   0:00.97 top
#  312 app       20   0  266m  60m 9668 S  1.8  3.3   1:13.25 org.volt.firsts
#  494 root      20   0 50508 1344 1060 S  1.8  0.1   1:04.07 dbus-daemon
#  839 app       20   0 96448 5660 3752 S  1.7  0.3   1:01.30 hdmicec-service
#  455 root      20   0 91212 7556 4244 S  1.6  0.4   1:02.91 avocd
#  413 root      20   0     0    0    0 S  0.9  0.0   0:29.96 aeMsgTaskMP0
#  423 root      20   0     0    0    0 S  0.7  0.0   0:23.00 thread_hdmi_rx
# 1585 root      20   0 43908 2272 1604 S  0.7  0.1   0:17.76 SNAP
# 2191 app       25   5  336m  73m  15m S  0.5  4.0   0:56.94 GIBBON_MAIN
#  129 root      RT   0     0    0    0 S  0.4  0.0   0:11.66 cfinteractive
#  656 root      20   0     0    0    0 D  0.4  0.0   0:14.97 ld_capture
# 1156 app       20   0  123m  11m 6532 S  0.4  0.6   0:24.05 services-fw
# 1163 root      20   0  117m 9428 6716 S  0.4  0.5   0:24.99 ci-daemon
################################################################################

TIMEOUT=200
CPU_TOP_PROCESS_VALUE=`top -bn 1 | grep '\<CPU'  --after-context=1 | grep -v  CPU | head -n 8  | awk '{ print $9}'`
MAX_VALUE=50
OUTPUT_FILE=top-output.txt

echo "start"
 
for i in `echo $TIMEOUT`

do
	if [ "${CPU_TOP_PROCESS_VALUE%%.*}" -ge "$MAX_VALUE" ]; then
		top -bn 1 | head -n 8  > $OUTPUT_FILE
		sleep 3; 
	else 
		if [ -d $OUTPUT_FILE ] ; then
			rm $OUTPUT_FILE
		fi
		echo "exit!!"
		#echo "${CPU_TOP_PROCESS_VALUE}"
		#echo ${CPU_TOP_PROCESS_VALUE%%.*}
		exit 1
	fi	
done

##UEP430x0953e8ffd4dd64137e66b8dfa9586108f3480b814c618bf4d178b6acf4318db6cd9eac88470b2b2ad71807bcf969a5c82f85f184f9cd373843d459403f9891683f71fc247be7de32b700aea2909e61d2d1b2682d6552b734f65ff94b2920bf2916bb14358916efba0008f29c6eb2c08b7c6178fec2c99b3ffd4d527685de8aa8018f8391750f97011edce54e8b009c2fbff3f45668365a1c4430f071529cb0f0346687a3b07c4e8e88656178114abfe8e9866479eceae04319574dcc4e9c7f1b15fa254a691b6d9043dfd2ee307e1dd9c8cfb1448acab79c95eb46491fa7b680ec297981c8b12e85f281e61ad74fd1e2818841d2a345b9f68dfc70443567b63eAAACAg==:UEP