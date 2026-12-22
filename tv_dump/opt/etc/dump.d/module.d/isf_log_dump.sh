#!/bin/sh
PATH=/bin:/usr/bin:/sbin:/usr/sbin

#--------------------------------------
#   isf
#--------------------------------------
export DISPLAY=:0.0
ISF_DEBUG=$1/isf
ISF_HOME=/opt/usr/home/owner/.config/.scim
ISF_SCIM_HOME=/root/.scim
ISF_DB=/opt/usr/home/owner/.applications/dbspace
/bin/mkdir -p ${ISF_DEBUG}
/bin/cat ${ISF_HOME}/isf.log > ${ISF_DEBUG}/isf.log
/bin/cat ${ISF_HOME}/config > ${ISF_DEBUG}/config
/bin/cat ${ISF_HOME}/global > ${ISF_DEBUG}/global
/bin/cat ${ISF_SCIM_HOME}/isf.log > ${ISF_DEBUG}/scim.log
/bin/cp ${ISF_DB}/.ime_info.db* ${ISF_DEBUG}/
/bin/sync

##UEP330x4988b0767795e32b117da2c8c810260b9f03a2808cd45af44f4584cde4d17be8149fd2921bdbcf4b0d6c08ef97453b983cb72e238c6c64b33e8286148e7b377f906f66407eec37edd6fd431d93a217109003fa0ebc99560a67954fe2910fe35a02523c131fd0ab36de45f140db756fdda71f58e1d9d46575d0c2f5453575aaa08d47e6f13a657420020353981fb8e5998b29c9af70272613dffd33a97502e51ea926a258c6de56cc21d951d28b1e44f1e33ed5a530c5dfb9a72714a56d30894f02bf98fb9cfd1521102abbf46f50d38dc079321850685808ae0fd05a22822592bec5a1883d7937d990cbd59947829ea7c2c0d43333a2f0d72d53c6bcef426bb7AAACAg==:UEP
